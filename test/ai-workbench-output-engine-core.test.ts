/*
 * 产出执行引擎核心用例（Phase 3 批次 2）：
 * - AC-01 存量启用产出一性次处置（同事务、幂等、0 条也写、失败回滚）；
 * - AC-02 启用闸门与引用存在性（渠道/事件存在与启用、保真、非法表达式）；
 * - AC-03 调度游标（注入时钟：准点、跳过不补跑、总开关关闭不生成、回拨不生成）、
 *   内容上限与复扫、失败隔离与独立最小间隔。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PlatformDatabase } from '../src/types/db.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  bootstrapLegacyOutputs,
  OUTPUT_BOOTSTRAP_REASON,
  OUTPUT_BOOTSTRAP_SETTING_KEY,
} from '../src/modules/ai-workbench/outputs/bootstrap.js';
import {
  outputGateErrors,
  channelMissingMessage,
} from '../src/modules/ai-workbench/outputs/gate.js';
import { evaluateOutputs } from '../src/modules/ai-workbench/outputs/engine.js';
import { contentProblem } from '../src/modules/ai-workbench/outputs/engine-common.js';
import {
  outputDailyCountOf,
  outputGlobalDailyCount,
  outputGlobalLastGenerateAt,
  resetOutputEngineState,
} from '../src/modules/ai-workbench/outputs/engine-state.js';
import { resetOutputDeliveryStateForTest } from '../src/modules/ai-workbench/outputs/summary-delivery.js';
import { OUTPUT_AUDIT_ACTIONS } from '../src/modules/ai-workbench/outputs/audit.js';
import { getOutputRow } from '../src/modules/ai-workbench/outputs/store.js';

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiout-eng-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function addOutput(
  db: PlatformDatabase,
  input: {
    type: string;
    title: string;
    definition: unknown;
    schedule?: string | null;
    delivery?: unknown;
    enabled?: number;
  },
): number {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_outputs
         (type, title, definition, schedule, delivery, enabled, content, last_generated_at,
          created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'proposal', 10, 10)`,
    )
    .run(
      input.type,
      input.title,
      JSON.stringify(input.definition),
      input.schedule ?? null,
      JSON.stringify(input.delivery ?? {}),
      input.enabled ?? 1,
    );
  return Number(info.lastInsertRowid);
}

function seedRefs(db: PlatformDatabase): void {
  const ts = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO notification_channels (id, name, type, enabled, config_encrypted, created_at, updated_at)
     VALUES (1, '渠道一', 'webhook', 1, '', ?, ?), (2, '渠道二', 'webhook', 0, '', ?, ?)`,
  ).run(ts, ts, ts, ts);
  db.prepare(
    `INSERT INTO status_page_events (id, title, status, scope_type, created_at, updated_at, resolved_at)
     VALUES (5, '事件五', 'resolved', 'all', ?, ?, ?)`,
  ).run(ts, ts, ts);
}

function collectAudit(): {
  entries: Array<Record<string, unknown>>;
  writer: { write(entry: Record<string, unknown>): void };
} {
  const entries: Array<Record<string, unknown>> = [];
  return { entries, writer: { write: (entry) => entries.push(entry) } };
}

function allRows(db: PlatformDatabase): Array<Record<string, unknown>> {
  return db.prepare('SELECT * FROM ai_workbench_outputs ORDER BY id').all() as Array<
    Record<string, unknown>
  >;
}

function seedLegacy(db: PlatformDatabase): {
  report: number;
  pm: number;
  widget: number;
  off: number;
} {
  return {
    report: addOutput(db, {
      type: 'report',
      title: '存量启用报表',
      definition: { reportKind: 'traffic', period: 'day' },
      schedule: '* * * * *',
      delivery: { channelIds: [99] },
    }),
    pm: addOutput(db, {
      type: 'postmortem',
      title: '存量启用复盘',
      definition: { markdown: '# 复盘', sourceEventId: 999 },
    }),
    widget: addOutput(db, {
      type: 'widget',
      title: '存量启用看板',
      definition: { metrics: ['traffic.requests'], display: { chart: 'line' } },
    }),
    off: addOutput(db, {
      type: 'widget',
      title: '存量停用看板',
      definition: { metrics: ['traffic.requests'], display: { chart: 'line' } },
      enabled: 0,
    }),
  };
}

test('AC-01 存量启用产出一性次处置：停用全部启用行、只改 enabled、幂等、0 条也写、失败回滚', (t) => {
  const db = makeDb(t);
  const ids = seedLegacy(db);
  const before = allRows(db);
  const audit = collectAudit();
  const warns: string[] = [];
  const run = (ms: number) =>
    bootstrapLegacyOutputs(
      db,
      () => ms,
      audit.writer,
      (m) => warns.push(m),
    );
  const first = run(1000);
  assert.deepEqual(first, { executed: true, disabled: 3 });
  const after = allRows(db);
  assert.deepEqual(
    after.map((r) => r.enabled),
    [0, 0, 0, 0],
  );
  for (let i = 0; i < before.length; i += 1) {
    for (const key of Object.keys(before[i])) {
      if (key === 'enabled') continue;
      assert.deepEqual(after[i][key], before[i][key], `列 ${key} 处置前后零变化`);
    }
  }
  assert.equal(audit.entries.length, 1, '汇总审计恰 1 条');
  assert.equal(audit.entries[0].action, OUTPUT_AUDIT_ACTIONS.bootstrapDisabled);
  assert.deepEqual(audit.entries[0].detail, { disabledCount: 3, reason: OUTPUT_BOOTSTRAP_REASON });
  assert.ok(db.prepare('SELECT 1 FROM settings WHERE key = ?').get(OUTPUT_BOOTSTRAP_SETTING_KEY));
  assert.deepEqual(run(2000), { executed: false, disabled: 0 });
  assert.equal(audit.entries.length, 1);
  db.prepare('UPDATE ai_workbench_outputs SET enabled = 1 WHERE id = ?').run(ids.report);
  assert.equal(run(3000).executed, false);
  assert.equal(getOutputRow(db, ids.report)?.enabled, 1, '重新启用不被再停用');
  assert.equal(getOutputRow(db, ids.pm)?.enabled, 0);
  assert.equal(getOutputRow(db, ids.widget)?.enabled, 0);
  assert.equal(getOutputRow(db, ids.off)?.enabled, 0);
  assert.deepEqual(warns, []);
});

test('AC-01 处置失败整体回滚并下次重试', (t) => {
  const db = makeDb(t);
  const id = addOutput(db, {
    type: 'widget',
    title: '回滚看板',
    definition: { metrics: ['traffic.requests'], display: { chart: 'line' } },
  });
  db.exec(
    `CREATE TRIGGER out_boot_fail BEFORE INSERT ON settings
     WHEN NEW.key = '${OUTPUT_BOOTSTRAP_SETTING_KEY}'
     BEGIN SELECT RAISE(ABORT, 'boom'); END`,
  );
  const audit = collectAudit();
  const warns: string[] = [];
  const failed = bootstrapLegacyOutputs(
    db,
    () => 100,
    audit.writer,
    (m) => warns.push(m),
  );
  assert.deepEqual(failed, { executed: false, disabled: 0 });
  assert.equal(getOutputRow(db, id)?.enabled, 1, '失败回滚：启用状态不变');
  assert.equal(audit.entries.length, 0);
  assert.equal(
    db.prepare('SELECT 1 FROM settings WHERE key = ?').get(OUTPUT_BOOTSTRAP_SETTING_KEY),
    undefined,
  );
  assert.ok(warns.some((m) => m.includes('存量处置失败')));
  db.exec('DROP TRIGGER out_boot_fail');
  assert.deepEqual(
    bootstrapLegacyOutputs(
      db,
      () => 200,
      audit.writer,
      (m) => warns.push(m),
    ),
    { executed: true, disabled: 1 },
  );
});

test('AC-01 停用条数为 0 也写标记与审计；审计失败保留业务', (t) => {
  const emptyDb = makeDb(t);
  const emptyAudit = collectAudit();
  const zero = bootstrapLegacyOutputs(
    emptyDb,
    () => 300,
    emptyAudit.writer,
    () => undefined,
  );
  assert.deepEqual(zero, { executed: true, disabled: 0 });
  assert.equal(emptyAudit.entries.length, 1);
  assert.deepEqual(emptyAudit.entries[0].detail, {
    disabledCount: 0,
    reason: OUTPUT_BOOTSTRAP_REASON,
  });
  assert.ok(
    emptyDb.prepare('SELECT 1 FROM settings WHERE key = ?').get(OUTPUT_BOOTSTRAP_SETTING_KEY),
  );
  const failDb = makeDb(t);
  addOutput(failDb, {
    type: 'widget',
    title: '审计失败看板',
    definition: { metrics: ['traffic.requests'], display: { chart: 'line' } },
  });
  const failWarns: string[] = [];
  const result = bootstrapLegacyOutputs(
    failDb,
    () => 400,
    {
      write: () => {
        throw new Error('audit down');
      },
    },
    (m) => failWarns.push(m),
  );
  assert.equal(result.executed, true);
  assert.ok(failWarns.some((m) => m.includes('汇总审计写入失败')));
});

function rowOf(db: PlatformDatabase, id: number) {
  const row = getOutputRow(db, id);
  assert.ok(row, '行存在');
  return row;
}

function assertGateChannels(db: PlatformDatabase): void {
  const report = (title: string, channelIds: number[]) =>
    addOutput(db, {
      type: 'report',
      title,
      definition: { reportKind: 'traffic', period: 'day' },
      schedule: '0 9 * * *',
      delivery: { channelIds },
      enabled: 0,
    });
  assert.deepEqual(outputGateErrors(db, rowOf(db, report('合法报表', [1]))), []);
  assert.ok(
    outputGateErrors(db, rowOf(db, report('悬空渠道报表', [9]))).includes(
      channelMissingMessage([9]),
    ),
  );
  assert.equal(channelMissingMessage([9]), '投递渠道不存在或已停用（编号：9）');
  assert.ok(
    outputGateErrors(db, rowOf(db, report('停用渠道报表', [2]))).includes(
      '投递渠道不存在或已停用（编号：2）',
    ),
  );
  const badCron = addOutput(db, {
    type: 'report',
    title: '非法表达式报表',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: 'not a cron',
    delivery: { channelIds: [1] },
    enabled: 0,
  });
  assert.ok(outputGateErrors(db, rowOf(db, badCron)).length > 0);
}

function assertGateEventsAndFidelity(db: PlatformDatabase): void {
  const pm = (title: string, sourceEventId: number | undefined, markdown = '# 复盘') =>
    addOutput(db, {
      type: 'postmortem',
      title,
      definition: { markdown, ...(sourceEventId === undefined ? {} : { sourceEventId }) },
      enabled: 0,
    });
  assert.ok(
    outputGateErrors(db, rowOf(db, pm('悬空事件复盘', 99))).includes('关联事件不存在（编号：99）'),
  );
  assert.deepEqual(outputGateErrors(db, rowOf(db, pm('合法复盘', 5))), []);
  const badDef = addOutput(db, {
    type: 'widget',
    title: '非法定义看板',
    definition: { metrics: ['no.such.metric'], display: { chart: 'line' } },
  });
  assert.ok(outputGateErrors(db, rowOf(db, badDef)).length > 0);
  const badFidelity = pm('保真失败复盘', 5, '见 https://example.com/secret');
  assert.ok(outputGateErrors(db, rowOf(db, badFidelity)).length > 0, '启用闸门含保真断言');
}

test('AC-02 启用闸门与引用存在性：渠道 / 事件 / 表达式 / 定义 / 保真', (t) => {
  const db = makeDb(t);
  seedRefs(db);
  assertGateChannels(db);
  assertGateEventsAndFidelity(db);
});

interface ScheduleCtx {
  db: PlatformDatabase;
  state: { now: number };
  audit: ReturnType<typeof collectAudit>;
  warns: string[];
  deps: {
    db: PlatformDatabase;
    clock: () => number;
    warn: (m: string) => void;
    audit: ReturnType<typeof collectAudit>['writer'];
  };
  id: number;
}

function setupSchedule(t: { after(fn: () => unknown): unknown }): ScheduleCtx {
  resetOutputEngineState();
  resetOutputDeliveryStateForTest();
  const db = makeDb(t);
  seedRefs(db);
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('ai_trigger_scheduler_enabled', '1')",
  ).run();
  const id = addOutput(db, {
    type: 'report',
    title: '每分钟流量报表',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: '* * * * *',
    delivery: {},
  });
  const state = { now: new Date(2026, 11, 29, 10, 0, 30).getTime() };
  const audit = collectAudit();
  const warns: string[] = [];
  const deps = {
    db,
    clock: () => state.now,
    warn: (m: string) => warns.push(m),
    audit: audit.writer,
  };
  return { db, state, audit, warns, deps, id };
}

async function assertScheduleCore(ctx: ScheduleCtx): Promise<void> {
  const { db, state, audit, deps, id } = ctx;
  assert.deepEqual(await evaluateOutputs(deps), { generated: 0, failed: 0, skipped: 0 });
  assert.equal(getOutputRow(db, id)?.content, null);
  state.now = new Date(2026, 11, 29, 10, 1, 5).getTime();
  let res = await evaluateOutputs(deps);
  assert.equal(res.generated, 1, '准点后一个评估周期内生成恰一次');
  const row = getOutputRow(db, id);
  assert.ok(String(row?.content).includes('## 总量'));
  assert.equal(row?.last_generated_at, state.now);
  assert.equal(row?.updated_at, 10, 'updated_at 不被生成污染');
  const generated = audit.entries.filter((e) => e.action === OUTPUT_AUDIT_ACTIONS.generated);
  assert.equal(generated.length, 1);
  assert.deepEqual(Object.keys(generated[0].detail as Record<string, unknown>).sort(), [
    'bytes',
    'outputId',
    'source',
    'title',
    'type',
    'windowEnd',
    'windowStart',
  ]);
  assert.equal(JSON.stringify(generated[0]).includes('## 总量'), false, '审计不含正文');
  assert.equal((await evaluateOutputs(deps)).generated, 0, '同一时刻重复评估不重复生成');
  state.now = new Date(2026, 11, 29, 10, 5, 5).getTime();
  res = await evaluateOutputs(deps);
  assert.equal(res.generated, 1, '跳过多个触发点只生成一次');
  assert.equal(getOutputRow(db, id)?.last_generated_at, state.now);
  const contentAfter = getOutputRow(db, id)?.content;
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'ai_trigger_scheduler_enabled'").run();
  state.now = new Date(2026, 11, 29, 10, 7, 5).getTime();
  assert.equal((await evaluateOutputs(deps)).generated, 0, '关闭总开关不生成');
  assert.equal(getOutputRow(db, id)?.content, contentAfter);
  db.prepare("UPDATE settings SET value = '1' WHERE key = 'ai_trigger_scheduler_enabled'").run();
  state.now = new Date(2026, 11, 29, 10, 8, 5).getTime();
  assert.equal((await evaluateOutputs(deps)).generated, 1, '重开后从下一触发点开始，不补跑');
  const beforeBack = getOutputRow(db, id)?.last_generated_at;
  state.now = new Date(2026, 11, 29, 10, 3, 0).getTime();
  assert.equal((await evaluateOutputs(deps)).generated, 0, '时钟回拨不生成');
  assert.equal(getOutputRow(db, id)?.last_generated_at, beforeBack);
}

async function assertScheduleIsolation(ctx: ScheduleCtx): Promise<void> {
  const { db, state, warns, deps, id } = ctx;
  db.prepare('UPDATE ai_workbench_outputs SET enabled = 0 WHERE id = ?').run(id);
  const report = (title: string, schedule: string) =>
    addOutput(db, {
      type: 'report',
      title,
      definition: { reportKind: 'traffic', period: 'day' },
      schedule,
      delivery: {},
    });
  const badId = report('非法表达式行', 'bad cron');
  const good2 = report('正常报表二', '* * * * *');
  const good3 = report('正常报表三', '* * * * *');
  state.now = new Date(2026, 11, 29, 10, 20, 5).getTime();
  const first = await evaluateOutputs(deps);
  assert.equal(first.generated, 0, '新行首次评估仅建立游标');
  assert.equal(first.skipped, 1, '非法表达式行按预检跳过计数');
  assert.ok(warns.some((m) => m.includes('时间表达式非法')));
  const badAudit = () =>
    ctx.audit.entries.filter(
      (e) =>
        e.action === OUTPUT_AUDIT_ACTIONS.generateFailed &&
        (e.detail as Record<string, unknown>).outputId === badId,
    );
  const generatedAudit = () =>
    ctx.audit.entries.filter(
      (e) =>
        e.action === OUTPUT_AUDIT_ACTIONS.generated &&
        (e.detail as Record<string, unknown>).outputId === badId,
    );
  assert.equal(badAudit().length, 1, '非法表达式首次评估写 schedule_invalid 审计恰 1 条');
  assert.equal((badAudit()[0].detail as Record<string, unknown>).failureKind, 'schedule_invalid');
  state.now = new Date(2026, 11, 29, 10, 21, 5).getTime();
  const res = await evaluateOutputs(deps);
  assert.equal(badAudit().length, 1, '同一次启动重复评估不新增行级预检审计');
  assert.equal(res.generated, 1, '坏行不影响好行');
  assert.equal(res.skipped, 2, '非法行跳过 + 第二行被独立最小间隔跳过（不排队、不补跑）');
  assert.equal(res.failed, 0);
  assert.equal(getOutputRow(db, badId)?.content, null);
  assert.equal(generatedAudit().length, 0, '非法行不写 generated 审计');
  assert.ok(getOutputRow(db, good2)?.last_generated_at);
  assert.equal(getOutputRow(db, good3)?.content, null);
  resetOutputEngineState();
  state.now = new Date(2026, 11, 29, 10, 22, 5).getTime();
  const afterRestart = await evaluateOutputs(deps);
  assert.equal(afterRestart.generated, 0, 'reset 后首次评估仅建立游标');
  assert.equal(badAudit().length, 2, 'reset（模拟重启）后再评估写第 2 条');
  assert.equal(warns.filter((m) => m.includes('时间表达式非法')).length, 2, '重启后告警再 1 次');
  assert.equal(contentProblem('x'.repeat(128 * 1024 + 1)), 'content_too_large');
  assert.equal(contentProblem('见 https://example.com'), 'content_unsafe');
  assert.equal(contentProblem('正常正文\n第二行'), null);
}

test('AC-03 调度游标与注入时钟：准点一次、跳过不补跑、总开关、回拨', async (t) => {
  await assertScheduleCore(setupSchedule(t));
});

test('AC-03 失败隔离与独立最小间隔、内容上限与复扫', async (t) => {
  await assertScheduleIsolation(setupSchedule(t));
});

test('AC-03/r2 行级预检失败不占预算：20 条悬空历史复盘与合法到点报表同评估，报表正常生成', async (t) => {
  resetOutputEngineState();
  resetOutputDeliveryStateForTest();
  const db = makeDb(t);
  seedRefs(db);
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('ai_trigger_scheduler_enabled', '1')",
  ).run();
  const state = { now: new Date(2026, 11, 29, 10, 0, 30).getTime() };
  const danglingIds = Array.from({ length: 20 }, (_, index) =>
    addOutput(db, {
      type: 'postmortem',
      title: `悬空历史复盘${index}`,
      definition: { markdown: '# 复盘', sourceEventId: 9000 + index },
    }),
  );
  const reportId = addOutput(db, {
    type: 'report',
    title: '合法到点报表',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: '* * * * *',
    delivery: {},
  });
  const audit = collectAudit();
  const warns: string[] = [];
  const deps = {
    db,
    clock: () => state.now,
    warn: (m: string) => warns.push(m),
    audit: audit.writer,
  };
  const first = await evaluateOutputs(deps);
  assert.equal(first.generated, 0);
  assert.equal(first.failed, 0);
  assert.equal(first.skipped, 20, '20 条悬空复盘按预检跳过');
  const failed = () =>
    audit.entries.filter((e) => e.action === OUTPUT_AUDIT_ACTIONS.generateFailed);
  assert.equal(failed().length, 20, '首次评估每条悬空行 1 条 event_missing 审计');
  assert.ok(
    failed().every((e) => (e.detail as Record<string, unknown>).failureKind === 'event_missing'),
  );
  assert.equal(outputGlobalDailyCount(state.now), 0, '悬空行不占全局日预算');
  assert.equal(outputGlobalLastGenerateAt(), 0, '悬空行不推进全局最小间隔');
  for (const id of danglingIds) assert.equal(outputDailyCountOf(id, state.now), 0);
  state.now = new Date(2026, 11, 29, 10, 1, 5).getTime();
  const second = await evaluateOutputs(deps);
  assert.equal(second.generated, 1, '合法报表到点正常生成，不被悬空行挤掉');
  assert.equal(second.failed, 0);
  assert.equal(second.skipped, 20);
  assert.equal(failed().length, 20, '同一次启动重复评估悬空行不再新增审计');
  const report = getOutputRow(db, reportId);
  assert.ok(String(report?.content).includes('## 总量'));
  assert.equal(report?.last_generated_at, state.now);
  assert.equal(outputGlobalDailyCount(state.now), 1, '仅合法报表消耗 1 次日预算');
  assert.equal(outputDailyCountOf(reportId, state.now), 1);
  for (const id of danglingIds) assert.equal(outputDailyCountOf(id, state.now), 0);
  const generated = audit.entries.filter((e) => e.action === OUTPUT_AUDIT_ACTIONS.generated);
  assert.equal(generated.length, 1);
  assert.equal((generated[0].detail as Record<string, unknown>).outputId, reportId);
});
