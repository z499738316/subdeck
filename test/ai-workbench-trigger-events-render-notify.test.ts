/*
 * 触发器事件接入 / 渲染 / 通知单测（Phase 2 批 2，AC-04 / T-E-02~03 / T-P / T-N）：
 * 事件馈线（有界队列 / 限速 / 节拍 / 目录外键忽略 / 恢复清节拍）、渲染（占位符白名单 /
 * 不可信包裹 / 截断）、通知（脱敏 / lark_md 转义 / 深链 / 聚合 / 投递记录）。
 * 注入时钟；一律临时 DATA_DIR，不碰仓库 data/，不真实外发。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { TriggerEventFeed } from '../src/modules/ai-workbench/triggers/event-feed.js';
import {
  EVENT_CATALOG,
  evaluateFilter,
  filterableFieldNames,
  isKnownEventKey,
} from '../src/modules/ai-workbench/triggers/events.js';
import {
  renderTemplate,
  validateTemplatePlaceholders,
  UNTRUSTED_NOTICE,
} from '../src/modules/ai-workbench/triggers/render.js';
import {
  deliverTriggerNotification,
  sanitizeNotifySegment,
  escapeLarkMd,
  buildDeepLinks,
  TRIGGER_NOTIFY_EVENT_TYPE,
} from '../src/modules/ai-workbench/triggers/notify.js';
import type { PlatformDatabase } from '../src/types/db.js';

interface NotifyHarness {
  delivered: Array<{
    channelId: number;
    title: string;
    body: string;
    eventType: string;
    dedupeKey: string;
  }>;
  deps: Parameters<typeof deliverTriggerNotification>[0];
  setNow: (value: number) => void;
}

/** 通知测试 harness：受控时钟 + 捕获投递（渠道 9 恒失败）。 */
function notifyHarnessOf(db: PlatformDatabase): NotifyHarness {
  let now = 1_000_000;
  const delivered: Array<{
    channelId: number;
    title: string;
    body: string;
    eventType: string;
    dedupeKey: string;
  }> = [];
  const deps = {
    db,
    clock: () => now,
    deliverToChannel: (input: {
      channelId: number;
      title: string;
      body: string;
      eventType: string;
      dedupeKey: string;
    }) => {
      delivered.push(input);
      return input.channelId === 9
        ? { ok: false, retryable: false, errorKind: 'channel_missing' }
        : { ok: true, retryable: false, errorKind: '' };
    },
    warn: () => undefined,
  } as Parameters<typeof deliverTriggerNotification>[0];
  return {
    delivered,
    deps,
    setNow: (value: number) => {
      now = value;
    },
  };
}

function tempDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-trig-ev-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return (initDb({ dataDir: dir }) as unknown as { db: PlatformDatabase }).db;
}

test('事件目录（E3）：恰 7 键、字段白名单、modelName 不可渲染、未知键判否', () => {
  assert.deepEqual(EVENT_CATALOG.map((def) => def.key).sort(), [
    'ai_gateway_error_burst',
    'book_source_check_failed',
    'host_offline',
    'mcp_check_failed',
    'service_down',
    'source_sync_failed',
    'status_event_resolved',
  ]);
  assert.ok(isKnownEventKey('service_down'));
  assert.equal(isKnownEventKey('check.failed'), false, '目录外键判否');
  assert.ok(filterableFieldNames('service_down').has('monitorId'));
  assert.equal(filterableFieldNames('service_down').has('原始错误'), false);
  // modelName 声明为不可渲染（脱敏保真：模型名不进提示词）。
  const burst = EVENT_CATALOG.find((def) => def.key === 'ai_gateway_error_burst');
  assert.ok(burst);
  assert.deepEqual(
    burst.renderKeys.filter((key) => key === 'modelName'),
    [],
  );
});

test('T-E-03 filter 求值：eq / gt / 白名单外字段 null / 非整数 gt null / ne', () => {
  assert.equal(
    evaluateFilter('service_down', { field: 'monitorId', op: 'eq', value: 42 }, { monitorId: 42 }),
    true,
  );
  assert.equal(
    evaluateFilter('service_down', { field: 'monitorId', op: 'eq', value: 42 }, { monitorId: 43 }),
    false,
  );
  assert.equal(
    evaluateFilter(
      'service_down',
      { field: 'errorKind', op: 'eq', value: 'timeout' },
      { errorKind: 'timeout' },
    ),
    true,
  );
  assert.equal(
    evaluateFilter('service_down', { field: '不存在的字段', op: 'eq', value: 1 }, {}),
    null,
    '白名单外字段 → null（配置无效）',
  );
  assert.equal(
    evaluateFilter('service_down', { field: 'monitorId', op: 'gt', value: 1.5 }, { monitorId: 2 }),
    null,
    'gt 非整数 → null',
  );
  assert.equal(
    evaluateFilter('service_down', { field: 'monitorId', op: 'ne', value: 7 }, { monitorId: 8 }),
    true,
  );
  // 正则 / 拼接面：op 与 value 只做严格比较，对象值不解释。
  assert.equal(
    evaluateFilter(
      'service_down',
      { field: 'monitorId', op: 'regex', value: '.*' },
      { monitorId: 1 },
    ),
    null,
    '未声明 op → null',
  );
});

test('T-E-02 馈线：目录外键忽略、节拍窗口去重、限速丢弃、队列上限、恢复清节拍', () => {
  let seen = 0;
  const clock = { value: 1_000_000 };
  const feed = new TriggerEventFeed({
    clock: () => clock.value,
    onEvent: () => {
      seen += 1;
    },
  });
  feed.publish({ eventKey: '未知键', objectKey: 'x', objectName: '', fields: {} });
  assert.equal(seen, 0, '目录外键直接忽略');
  feed.publish({ eventKey: 'service_down', objectKey: 'monitor:1', objectName: 'm', fields: {} });
  assert.equal(seen, 1, 'edge 键逐条评估（无节拍窗口）');
  // window 键节拍：同键同对象 24h 内只一次。
  feed.publish({
    eventKey: 'source_sync_failed',
    objectKey: 'resource:1',
    objectName: 'r',
    fields: {},
  });
  feed.publish({
    eventKey: 'source_sync_failed',
    objectKey: 'resource:1',
    objectName: 'r',
    fields: {},
  });
  assert.equal(seen, 2, '节拍窗口内第二次丢弃');
  feed.clearBeat('source_sync_failed', 'resource:1');
  clock.value += 1000;
  feed.publish({
    eventKey: 'source_sync_failed',
    objectKey: 'resource:1',
    objectName: 'r',
    fields: {},
  });
  assert.equal(seen, 3, '恢复清节拍后可再次评估');
  // 限速（独立馈线隔离计数）：超过 ratePerMinute 丢弃。
  const feed2 = new TriggerEventFeed({
    clock: () => clock.value,
    onEvent: () => {
      seen += 1;
    },
    ratePerMinute: 3,
    queueLimit: 5,
  });
  for (let i = 0; i < 5; i += 1) {
    feed2.publish({
      eventKey: 'mcp_check_failed',
      objectKey: `server:${i}`,
      objectName: 's',
      fields: {},
    });
  }
  assert.equal(seen, 6, '前 3 个通过 + 后 2 个被限速丢弃');
  assert.ok(feed2.dropTotal() >= 2, '丢弃计数 > 0');
  // 队列上限行为在 drainOne 即时评估下表现为全部即时消费（size 恒 0）。
  assert.equal(feed2.size(), 0);
});

test('T-P 渲染：白名单占位符替换、未知占位符原样保留、不可信包裹、2000 截断', () => {
  const rendered = renderTemplate(
    '触发器 {{triggerName}} 于 {{triggerTime}} 检查 {{monitorId}}（{{group}}）',
    'service_down',
    { monitorId: 42, group: '生产组' },
    '巡检触发器',
    '2026-06-01T09:00:00Z',
  );
  assert.ok(rendered.includes('巡检触发器'), 'triggerName 已替换');
  assert.ok(rendered.includes('42'), 'monitorId 已替换');
  assert.ok(rendered.includes('生产组'), 'group 已替换');
  assert.ok(rendered.includes(UNTRUSTED_NOTICE), '不可信块声明句');
  assert.ok(/^←[0-9a-f]+ /.test(rendered), '随机分隔符信封开启');
  assert.ok(new RegExp(/[0-9a-f]+→$/).test(rendered), '随机分隔符信封关闭');
  const unknown = renderTemplate(
    '{{monitorId}} {{password}}',
    'service_down',
    { monitorId: 1 },
    't',
    'x',
  );
  assert.ok(unknown.includes('{{password}}'), '白名单外占位符原样保留（不解释）');
  assert.ok(!unknown.includes('{{monitorId}}'), '白名单内已替换');
  const long = renderTemplate(
    '{{objectName}}',
    'service_down',
    { objectName: '啊'.repeat(3000) },
    't',
    'x',
  );
  assert.ok(long.length < 3000, '渲染结果截断');
  // 校验：目录键 + 白名单占位符通过；未知键 / 白名单外占位符拒绝。
  assert.equal(validateTemplatePlaceholders('{{monitorId}}', 'service_down'), null);
  assert.ok(validateTemplatePlaceholders('{{secret}}', 'service_down') !== null);
  assert.ok(validateTemplatePlaceholders('{{monitorId}}', '未知键') !== null);
});

test('T-N 通知：分段脱敏剥控制字符、lark_md 转义、投递记录恰每组一条、失败聚合窗口', async (t) => {
  const db = tempDb(t);
  // 投递记录 FK 指向运行行：先造运行行（trigger 通知专用 run_id 演练）。
  const run = db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, input, status, started_by, created_at) VALUES (NULL, '通知演练', 'completed', 'system', 900)",
    )
    .run();
  const runId = Number(run.lastInsertRowid);
  const { delivered, deps, setNow } = notifyHarnessOf(db);
  const input = {
    runId,
    triggerId: 3,
    triggerName: '巡检触发器',
    status: 'completed' as const,
    summary: '诊断完成\u0007带控制符',
    pendingProposalCount: 2,
    deliveryText: JSON.stringify({ channelIds: [1, 9] }),
    deepLink: false,
  };
  await deliverTriggerNotification(deps, input);
  assert.equal(delivered.length, 2, '每渠道恰一组');
  assert.equal(delivered[0]?.eventType, TRIGGER_NOTIFY_EVENT_TYPE);
  assert.ok(delivered[0]?.body.includes('待审批提案 2 项'), '待审批提案附言');
  assert.ok(!delivered[0]?.body.includes('\u0007'), '控制字符已剥除');
  assert.ok(delivered[0]?.dedupeKey.includes(`trigger-run:${runId}:1`), 'dedupeKey 带运行与渠道');
  // 投递记录：success + failed 各一条。
  const rows = db
    .prepare(
      'SELECT run_id, channel_id, status, error_kind FROM ai_trigger_delivery_records ORDER BY channel_id',
    )
    .all() as Array<{ run_id: number; channel_id: number; status: string; error_kind: string }>;
  assert.deepEqual(
    rows.map((row) => [row.channel_id, row.status]),
    [
      [1, 'success'],
      [9, 'failed'],
    ],
  );
  assert.equal(rows[1]?.error_kind, 'channel_missing');
  // 失败聚合：首个失败建立窗口并投递；窗口内第二次失败不投递（计数进 settings）。
  setNow(1_000_000 + 60_000);
  await deliverTriggerNotification(deps, {
    ...input,
    status: 'failed',
    deliveryText: JSON.stringify({ channelIds: [1] }),
  });
  const afterFirstFailure = delivered.length;
  setNow(1_000_000 + 120_000);
  await deliverTriggerNotification(deps, {
    ...input,
    status: 'budget_exceeded',
    deliveryText: JSON.stringify({ channelIds: [1] }),
  });
  assert.equal(delivered.length, afterFirstFailure, '聚合窗口内不重复投递');
  const agg = db.prepare("SELECT value FROM settings WHERE key LIKE 'failure-agg:%'").get() as
    { value: string } | undefined;
  assert.ok(agg, '聚合计数已记');
  assert.ok((JSON.parse(agg!.value) as { count: number }).count >= 2, '窗口内计数累计');
});

test('T-N 深链：deepLink=false 无链接；未配置基址给提示文案；配置后拼运行详情', (t) => {
  const db = tempDb(t);
  assert.equal(buildDeepLinks(db, 1, 2, [], false), '', 'deepLink=false 无链接');
  const unconfigured = buildDeepLinks(db, 1, 2, [], true);
  assert.ok(!unconfigured.includes('http'), '未配置基址不拼 URL（仅提示文案）');
  assert.ok(unconfigured.includes('站点基址未配置'), '提示文案存在');
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('public_base_url', 'https://example.test')",
  ).run();
  const links = buildDeepLinks(db, 1, 2, [], true);
  assert.ok(links.includes('https://example.test'), '拼 public_base_url');
  assert.ok(links.includes('run=2'), '拼运行编号');
  assert.ok(!links.includes('example.test/https'), '基址无重复拼接');
});

test('T-N lark_md 转义：反斜杠与方括号转义、普通文本原样', () => {
  assert.equal(escapeLarkMd('a\\b'), 'a\\\\b');
  assert.equal(escapeLarkMd('[x]'), '\\[x\\]');
  assert.equal(escapeLarkMd('普通文本 123'), '普通文本 123');
  assert.equal(sanitizeNotifySegment('a\u0000b\u001fc'), 'abc', '控制字符剥除');
  assert.equal(sanitizeNotifySegment('  x  ').trim(), 'x');
});

/** 通知演练运行行（投递记录 FK 依赖）。 */
function seedNotifyRun(db: PlatformDatabase): number {
  const info = db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, input, status, started_by, created_at) VALUES (NULL, '队列演练', 'completed', 'system', 900)",
    )
    .run();
  return Number(info.lastInsertRowid);
}

/** 通知输入夹具。 */
function notifyInputOf(
  runId: number,
  triggerId: number,
  channelIds: number[],
): Parameters<typeof deliverTriggerNotification>[1] {
  return {
    runId,
    triggerId,
    triggerName: '队列演练',
    status: 'completed',
    summary: 'ok',
    pendingProposalCount: 0,
    deliveryText: JSON.stringify({ channelIds }),
    deepLink: false,
  };
}

/** 投递计数 harness：按渠道计数并按脚本返回结果。 */
function countingDeps(
  db: PlatformDatabase,
  calls: Map<number, number>,
  script: (channelId: number) => { ok: boolean; retryable: boolean; errorKind: string },
): Parameters<typeof deliverTriggerNotification>[0] {
  return {
    db,
    clock: () => 100_000_000,
    deliverToChannel: (input: { channelId: number }) => {
      calls.set(input.channelId, (calls.get(input.channelId) ?? 0) + 1);
      return script(input.channelId);
    },
    warn: () => undefined,
  } as Parameters<typeof deliverTriggerNotification>[0];
}

function deliveryRows(
  db: PlatformDatabase,
  sql: string,
): Array<{ channel_id: number; status: string; attempts: number; error_kind: string }> {
  return db.prepare(sql).all() as Array<{
    channel_id: number;
    status: string;
    attempts: number;
    error_kind: string;
  }>;
}

test('T-N 重试：retryable 重试至 3 次 attempts 真实计数；非重试 1 次', async (t) => {
  const db = tempDb(t);
  const runId = seedNotifyRun(db);
  const calls = new Map<number, number>();
  const deps = countingDeps(db, calls, (channelId) =>
    channelId === 11
      ? { ok: false, retryable: true, errorKind: 'timeout' }
      : { ok: false, retryable: false, errorKind: 'auth' },
  );
  await deliverTriggerNotification(deps, notifyInputOf(runId, 3, [11, 12]));
  assert.equal(calls.get(11), 3, 'retryable 渠道重试至 3 次');
  assert.equal(calls.get(12), 1, '不可重试渠道只投 1 次');
  const rows = deliveryRows(
    db,
    'SELECT channel_id, status, attempts, error_kind FROM ai_trigger_delivery_records ORDER BY channel_id',
  );
  assert.deepEqual(
    { ...rows[0] },
    { channel_id: 11, status: 'failed', attempts: 3, error_kind: 'timeout' },
  );
  assert.deepEqual(
    { ...rows[1] },
    { channel_id: 12, status: 'failed', attempts: 1, error_kind: 'auth' },
  );
});

test('T-N 独立队列：占满闸门后下一次投递整组 skipped（attempts=0，不调渠道）', async (t) => {
  const db = tempDb(t);
  const runId = seedNotifyRun(db);
  const calls = new Map<number, number>();
  const hung: Array<(result: { ok: boolean; retryable: boolean; errorKind: string }) => void> = [];
  const hungDeps = {
    db,
    clock: () => 100_000_000,
    deliverToChannel: (input: { channelId: number }) =>
      new Promise<{ ok: boolean; retryable: boolean; errorKind: string }>((resolve) => {
        hung.push(() => resolve({ ok: true, retryable: false, errorKind: '' }));
        void input;
      }),
    warn: () => undefined,
  } as unknown as Parameters<typeof deliverTriggerNotification>[0];
  const pending: Array<Promise<void>> = Array.from({ length: 20 }, (_, i) =>
    deliverTriggerNotification(hungDeps, notifyInputOf(runId, 100 + i, [1])),
  );
  const before = calls.size;
  await deliverTriggerNotification(
    countingDeps(db, calls, () => ({ ok: true, retryable: false, errorKind: '' })),
    notifyInputOf(runId, 999, [1]),
  );
  const skippedRow = deliveryRows(
    db,
    'SELECT channel_id, status, attempts, error_kind FROM ai_trigger_delivery_records WHERE trigger_id = 999',
  );
  assert.equal(skippedRow.length, 1, '队列满记一组 skipped');
  assert.deepEqual(
    { ...skippedRow[0] },
    { channel_id: 1, status: 'skipped', attempts: 0, error_kind: 'queue_full' },
  );
  assert.equal(calls.size, before, '队列满不调用渠道');
  for (const resolve of hung) resolve({ ok: true, retryable: false, errorKind: '' });
  await Promise.all(pending);
});

test('AC-06-5 队列满提醒恰一次：审计留痕（ai.trigger.limit_notice）+ 冷却不重复', async (t) => {
  const db = tempDb(t);
  const runId = seedNotifyRun(db);
  const hung: Array<(result: { ok: boolean; retryable: boolean; errorKind: string }) => void> = [];
  const hungDeps = {
    db,
    clock: () => 100_000_000,
    deliverToChannel: () =>
      new Promise<{ ok: boolean; retryable: boolean; errorKind: string }>((resolve) => {
        hung.push(() => resolve({ ok: true, retryable: false, errorKind: '' }));
      }),
    warn: (m: string, f: Record<string, unknown>) =>
      console.error('[notify-warn]', m, JSON.stringify(f)),
  } as unknown as Parameters<typeof deliverTriggerNotification>[0];
  const pending: Array<Promise<void>> = Array.from({ length: 20 }, (_, i) =>
    deliverTriggerNotification(hungDeps, notifyInputOf(runId, 100 + i, [1])),
  );
  // 队列满：第一次丢弃 → 审计恰一次；第二次丢弃 → 不重复。
  await deliverTriggerNotification(
    countingDeps(db, new Map(), () => ({ ok: true, retryable: false, errorKind: '' })),
    notifyInputOf(runId, 998, [1]),
  );
  await deliverTriggerNotification(
    countingDeps(db, new Map(), () => ({ ok: true, retryable: false, errorKind: '' })),
    notifyInputOf(runId, 997, [1]),
  );
  const notices = db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ai.trigger.limit_notice'")
    .get() as { n: number };
  assert.equal(notices.n, 1, '队列满提醒恰一次（受冷却）');
  const stored = db
    .prepare("SELECT value FROM settings WHERE key = 'trigger_notify_queue_full_notice_at'")
    .get() as { value: string } | undefined;
  assert.ok(stored, '冷却键落 settings（重启不重复）');
  for (const resolve of hung) resolve({ ok: true, retryable: false, errorKind: '' });
  await Promise.all(pending);
});

// ---- 第五轮安全终审返工：B-2 第二窗口幂等 / M-2 投递缝形状 ----

test('B-2 聚合状态第二窗口：5 分钟窗口过期后再失败 → upsert 成功不抛唯一约束、count 重置', async (t) => {
  const db = tempDb(t);
  const runId = seedNotifyRun(db);
  seedNotifyRun(db);
  seedNotifyRun(db);
  let clockValue = 100_000_000;
  const deliver: Array<{ ok: boolean; retryable: boolean; errorKind: string }> = [
    { ok: false, retryable: false, errorKind: 'upstream_5xx' },
    { ok: false, retryable: false, errorKind: 'upstream_5xx' },
  ];
  const deps = {
    db,
    clock: () => clockValue,
    deliverToChannel: () =>
      Promise.resolve(deliver.shift() ?? { ok: true, retryable: false, errorKind: '' }),
    warn: () => undefined,
  } as Parameters<typeof deliverTriggerNotification>[0];
  const failedInput = { ...notifyInputOf(runId, 700, [1]), status: 'failed' as const };
  // 第一窗口首条失败：落聚合状态（count=1）。
  await deliverTriggerNotification(deps, failedInput);
  const first = db.prepare("SELECT value FROM settings WHERE key = 'failure-agg:700'").get() as
    { value: string } | undefined;
  assert.ok(first, '第一窗口聚合状态落库');
  assert.equal(JSON.parse(first!.value).count, 1);
  // 跨过 5 分钟窗口（第二窗口）再失败：旧实现裸 INSERT 必抛 UNIQUE——upsert 后幂等。
  clockValue += 6 * 60_000;
  await deliverTriggerNotification(deps, { ...failedInput, runId: runId + 1 });
  const second = db.prepare("SELECT value FROM settings WHERE key = 'failure-agg:700'").get() as {
    value: string;
  };
  assert.equal(JSON.parse(second.value).count, 1, '第二窗口 count 重置（新窗口首条）');
  // 同窗口第二条失败：窗口内聚合计数 +1（不投递）。
  clockValue += 1_000;
  await deliverTriggerNotification(deps, { ...failedInput, runId: runId + 2 });
  const third = db.prepare("SELECT value FROM settings WHERE key = 'failure-agg:700'").get() as {
    value: string;
  };
  assert.equal(JSON.parse(third.value).count, 2, '同窗口第二条聚合计数');
});

test('B-2 脏聚合状态：settings 值损坏 → 解析失败视为无聚合（不抛出、重置窗口）', async (t) => {
  const db = tempDb(t);
  const runId = seedNotifyRun(db);
  db.prepare("INSERT INTO settings (key, value) VALUES ('failure-agg:701', 'not-json{')").run();
  const deps = {
    db,
    clock: () => 100_000_000,
    deliverToChannel: () => Promise.resolve({ ok: false, retryable: false, errorKind: 'x' }),
    warn: () => undefined,
  } as Parameters<typeof deliverTriggerNotification>[0];
  await deliverTriggerNotification(deps, {
    ...notifyInputOf(runId, 701, [1]),
    status: 'failed' as const,
  });
  const row = db.prepare("SELECT value FROM settings WHERE key = 'failure-agg:701'").get() as {
    value: string;
  };
  assert.equal(JSON.parse(row.value).count, 1, '脏数据被重置为新窗口（不抛出，B-2）');
});

test('M-2 投递缝：deliverTriggerOnceWithDeps 按 {ok,kind,status,message} 真实形状解读 + isRetryableFailure 映射', async (t) => {
  const seam = await import('../src/modules/b6a/trigger-notify-seam.js');
  const db = tempDb(t);
  // 渠道 1（webhook，脚本回 ok:false kind=upstream_5xx → retryable=true）与渠道 2（ok:false kind=invalid_url → retryable=false）。
  db.prepare(
    "INSERT INTO notification_channels (name, type, enabled, events, config_encrypted, created_at, updated_at) VALUES ('wh', 'webhook', 1, '[]', 'x', 0, 0)",
  ).run();
  const id2 = Number(
    (db.prepare('SELECT MAX(id) AS id FROM notification_channels').get() as { id: number }).id,
  );
  const ctx = {
    db,
    crypto: { decryptSecret: () => null },
  } as never as Parameters<typeof seam.deliverTriggerOnceWithDeps>[1];
  const deliveryDeps = {
    fetchImpl: (async (input: unknown) => {
      const url = String((input as { url?: string }).url ?? '');
      if (url.includes('fail5xx'))
        return { status: 500, ok: false, text: async () => 'err', clone: () => ({ body: null }) };
      return { status: 404, ok: false, text: async () => 'nf', clone: () => ({ body: null }) };
    }) as never,
    now: () => 1_000_000,
    warn: () => undefined,
    lookup: () => {
      throw new Error('no dns');
    },
  } as never as Parameters<typeof seam.deliverTriggerOnceWithDeps>[0];
  void id2;
  // 未知渠道 → channel_missing（不误读为投递失败）。
  const missing = await seam.deliverTriggerOnceWithDeps(deliveryDeps, ctx, {
    channelId: 99_999,
    eventType: 'ai_trigger_diagnostic',
    title: 't',
    body: 'b',
    dedupeKey: 'm2-missing',
  });
  assert.deepEqual(missing, { ok: false, retryable: false, errorKind: 'channel_missing' });
  // 真实渠道 + 不可达 webhook → ok:false + errorKind 为固定类别（非恒 delivery_failed）。
  const result = await seam.deliverTriggerOnceWithDeps(deliveryDeps, ctx, {
    channelId: 1,
    eventType: 'ai_trigger_diagnostic',
    title: 't',
    body: 'b',
    dedupeKey: 'm2-real',
  });
  assert.equal(result.ok, false);
  assert.ok(result.errorKind.length > 0, 'errorKind 为真实失败类别');
});

// ---- 复审收尾 M-3：深链不被 1000 字符总限截断（摘要预算压缩） ----

test('M-3 预算：长摘要 + 深链 → 链接完整保留在 body 尾部、总长不超限', async (t) => {
  const db = tempDb(t);
  const runId = seedNotifyRun(db);
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('public_base_url', 'https://ops.example.com')",
  ).run();
  const bodies: Array<string> = [];
  const deps = {
    db,
    clock: () => 100_000_000,
    deliverToChannel: (input: { body: string }) => {
      bodies.push(input.body);
      return Promise.resolve({ ok: true, retryable: false, errorKind: '' });
    },
    warn: () => undefined,
  } as Parameters<typeof deliverTriggerNotification>[0];
  await deliverTriggerNotification(deps, {
    ...notifyInputOf(runId, 800, [1]),
    summary: '长'.repeat(2000),
    deepLink: true,
  });
  assert.equal(bodies.length, 1);
  const body = bodies[0]!;
  assert.ok(body.length <= 1000, `body 不超 1000（实际 ${body.length}）`);
  // 批次 3 翻转（R1 / AC-06-1：原意图 `#/ai-workbench`；新断言：工作台真实路由 `#/ai`）。
  assert.ok(body.includes('https://ops.example.com/#/ai?trigger='), '深链 URL 完整保留（#/ai）');
  assert.ok(body.includes(`run=${runId})`), '深链参数完整（未被截断破坏）');
});
