/*
 * 行级预检审计生命周期（r5 / I1–I5）与 sourceEventId 形状（t1）引擎级用例：
 * - I1 预检失败三类路径均不占预算（日计数 / 全局最小间隔 / 在途名额 = 0）；
 * - I2 连续失效每进程至多 1 条、reset（模拟重启）后再 1 条（既有用例已覆盖，本文件补充断言）；
 * - I3 1001 个（行, 类别）键连续评估两次每键恰 1 条（无容量淘汰重复）；
 * - I4 审计写失败不占键、1 小时限频重试成功后不再重复；deps.audit 缺失不进入重试循环；
 * - I5 行通过预检后清键，再失效再记 1 条（schedule_invalid / event_missing）；
 * - t1 sourceEventId 七种非法形状（含超出安全整数范围）均 invalid_definition 且不占预算。
 * 全部临时 DATA_DIR（700），用后清理；唯一前缀 aiout-precheck-。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { evaluateOutputs } from '../src/modules/ai-workbench/outputs/engine.js';
import {
  outputDailyCountOf,
  outputGlobalDailyCount,
  outputGlobalLastGenerateAt,
  outputInFlightSize,
  resetOutputEngineState,
} from '../src/modules/ai-workbench/outputs/engine-state.js';
import { resetOutputDeliveryStateForTest } from '../src/modules/ai-workbench/outputs/summary-delivery.js';
import { OUTPUT_AUDIT_ACTIONS } from '../src/modules/ai-workbench/outputs/audit.js';
import { getOutputDetailView } from '../src/modules/ai-workbench/outputs/view.js';
import type { PlatformDatabase } from '../src/types/db.js';

const PREFIX = 'aiout-precheck-';

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  resetOutputEngineState();
  resetOutputDeliveryStateForTest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${PREFIX}db-`));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('ai_trigger_scheduler_enabled', '1')",
  ).run();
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

function seedEvent(db: PlatformDatabase, id: number, status: 'resolved' | 'investigating'): void {
  const ts = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO status_page_events (id, title, status, scope_type, created_at, updated_at, resolved_at)
     VALUES (?, ?, ?, 'all', ?, ?, ?)`,
  ).run(id, `事件${id}`, status, ts, ts, status === 'resolved' ? ts : null);
}

function collectAudit() {
  const entries: Array<Record<string, unknown>> = [];
  return { entries, writer: { write: (entry: Record<string, unknown>) => entries.push(entry) } };
}

function failedAudits(entries: Array<Record<string, unknown>>, outputId?: number) {
  return entries.filter(
    (entry) =>
      entry.action === OUTPUT_AUDIT_ACTIONS.generateFailed &&
      (outputId === undefined || (entry.detail as Record<string, unknown>).outputId === outputId),
  );
}

const NOW = new Date(2026, 11, 29, 10, 0, 30).getTime();

test('I1 三类预检路径均不占预算（schedule_invalid / 报表 invalid_definition / event_missing）', async (t) => {
  const db = makeDb(t);
  const badCronId = addOutput(db, {
    type: 'report',
    title: '非法表达式报表',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: 'bad cron',
  });
  const badDefId = addOutput(db, {
    type: 'report',
    title: '非法定义报表',
    definition: { reportKind: 'traffic', period: 'day', extra: true },
    schedule: '0 9 * * *',
  });
  const danglingId = addOutput(db, {
    type: 'postmortem',
    title: '悬空复盘',
    definition: { markdown: '# 复盘', sourceEventId: 9999 },
  });
  const audit = collectAudit();
  const warns: string[] = [];
  const deps = {
    db,
    clock: () => NOW,
    warn: (message: string) => warns.push(message),
    audit: audit.writer,
  };
  const result = await evaluateOutputs(deps);
  assert.equal(result.generated, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.skipped, 3, '三条预检失败行均计入 skipped');
  assert.equal(outputGlobalDailyCount(NOW), 0, '不占全局日预算');
  assert.equal(outputGlobalLastGenerateAt(), 0, '不推进全局最小间隔');
  assert.equal(outputInFlightSize(), 0, '不占在途名额');
  for (const id of [badCronId, badDefId, danglingId]) {
    assert.equal(outputDailyCountOf(id, NOW), 0, '不占单产出日预算');
  }
  assert.deepEqual(
    failedAudits(audit.entries).map((entry) => (entry.detail as Record<string, unknown>).outputId),
    [badCronId, badDefId, danglingId],
  );
  assert.deepEqual(
    failedAudits(audit.entries).map(
      (entry) => (entry.detail as Record<string, unknown>).failureKind,
    ),
    ['schedule_invalid', 'invalid_definition', 'event_missing'],
  );
  for (const entry of failedAudits(audit.entries)) {
    assert.deepEqual(
      Object.keys(entry.detail as Record<string, unknown>).sort(),
      ['failureKind', 'outputId', 'title', 'type'],
      '审计 detail 仍为四键标量白名单',
    );
  }
});

test('I2/I3 1001 个键连续评估两次每键恰 1 条（无容量淘汰重复）；reset 后再 1 条', async (t) => {
  const db = makeDb(t);
  const total = 1001;
  const insert = db.prepare(
    `INSERT INTO ai_workbench_outputs
       (type, title, definition, schedule, delivery, enabled, content, last_generated_at,
        created_by, created_at, updated_at)
     VALUES ('report', ?, ?, 'bad cron', '{}', 1, NULL, NULL, 'proposal', 10, 10)`,
  );
  const ids: number[] = [];
  for (let index = 0; index < total; index += 1) {
    const info = insert.run(
      `${PREFIX}坏报表${index}`,
      JSON.stringify({ reportKind: 'traffic', period: 'day' }),
    );
    ids.push(Number(info.lastInsertRowid));
  }
  const audit = collectAudit();
  const deps = {
    db,
    clock: () => NOW,
    warn: () => undefined,
    audit: audit.writer,
  };
  const first = await evaluateOutputs(deps);
  assert.equal(first.skipped, total);
  assert.equal(first.failed, 0);
  assert.equal(failedAudits(audit.entries).length, total, '每键恰 1 条 generate_failed');
  const second = await evaluateOutputs({ ...deps, clock: () => NOW + 30_000 });
  assert.equal(second.skipped, total);
  assert.equal(failedAudits(audit.entries).length, total, '第二次评估无淘汰重复审计');
  const perRow = new Map<number, number>();
  for (const entry of failedAudits(audit.entries)) {
    const id = (entry.detail as Record<string, unknown>).outputId as number;
    perRow.set(id, (perRow.get(id) ?? 0) + 1);
  }
  assert.equal(perRow.size, total, '1001 个不同（行, 类别）键全部覆盖');
  for (const id of ids) assert.equal(perRow.get(id), 1, `行 ${id} 恰 1 条`);
  assert.equal(outputGlobalDailyCount(NOW), 0);
  assert.equal(outputGlobalLastGenerateAt(), 0);
  assert.equal(outputInFlightSize(), 0);
  resetOutputEngineState();
  await evaluateOutputs({ ...deps, clock: () => NOW + 60_000 });
  assert.equal(failedAudits(audit.entries).length, total * 2, 'reset（模拟重启）后每键再 1 条');
});

test('I4 审计写失败不占键：1 小时限频重试成功后不再重复；告警不逐评估刷屏', async (t) => {
  const db = makeDb(t);
  const id = addOutput(db, {
    type: 'report',
    title: '审计失败报表',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: 'bad cron',
  });
  let fail = true;
  const entries: Array<Record<string, unknown>> = [];
  let attempts = 0;
  const writer = {
    write: (entry: Record<string, unknown>) => {
      attempts += 1;
      if (fail) throw new Error('audit down');
      entries.push(entry);
    },
  };
  const warns: string[] = [];
  const deps = {
    db,
    clock: () => NOW,
    warn: (message: string) => warns.push(message),
    audit: writer,
  };
  const first = await evaluateOutputs(deps);
  assert.equal(first.skipped, 1);
  assert.equal(first.failed, 0);
  assert.equal(attempts, 1, '首次尝试写入 1 次');
  assert.equal(entries.length, 0, '写失败未落审计');
  assert.equal(outputGlobalDailyCount(NOW), 0);
  assert.equal(outputGlobalLastGenerateAt(), 0);
  assert.equal(outputInFlightSize(), 0);
  const warnsAfterFirst = warns.length;
  assert.ok(warnsAfterFirst >= 1, '失败有一次预检告警');
  await evaluateOutputs({ ...deps, clock: () => NOW + 30_000 });
  assert.equal(attempts, 1, '1 小时内不重复尝试写入（不逐评估重试）');
  assert.equal(warns.length, warnsAfterFirst, '1 小时内不重复告警');
  fail = false;
  const retryAt = NOW + 3_600_000;
  await evaluateOutputs({ ...deps, clock: () => retryAt });
  assert.equal(attempts, 2, '满 1 小时重试 1 次');
  assert.equal(entries.length, 1, '重试成功恰 1 条审计');
  assert.equal((entries[0].detail as Record<string, unknown>).outputId, id);
  assert.equal((entries[0].detail as Record<string, unknown>).failureKind, 'schedule_invalid');
  const warnsAfterRetry = warns.length;
  await evaluateOutputs({ ...deps, clock: () => retryAt + 30_000 });
  await evaluateOutputs({ ...deps, clock: () => retryAt + 7_200_000 });
  assert.equal(attempts, 2, '成功后不再重复写入');
  assert.equal(entries.length, 1);
  assert.equal(warns.length, warnsAfterRetry, '成功后不再告警');
});

test('I4b 审计写入器返回 false（不抛错）：预检键不占、1 小时内不重复重试与告警、满 1 小时后重试且审计恰 1 条', async (t) => {
  const db = makeDb(t);
  const id = addOutput(db, {
    type: 'report',
    title: '审计返回 false 报表',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: 'bad cron',
  });
  let fail = true;
  const entries: Array<Record<string, unknown>> = [];
  let attempts = 0;
  const writer = {
    write: (entry: Record<string, unknown>) => {
      attempts += 1;
      if (fail) return false;
      entries.push(entry);
      return true;
    },
  };
  const warns: string[] = [];
  const deps = {
    db,
    clock: () => NOW,
    warn: (message: string) => warns.push(message),
    audit: writer,
  };
  const first = await evaluateOutputs(deps);
  assert.equal(first.skipped, 1);
  assert.equal(first.failed, 0);
  assert.equal(attempts, 1, '首次尝试写入 1 次');
  assert.equal(entries.length, 0, '返回 false 未落审计');
  assert.equal(outputGlobalDailyCount(NOW), 0);
  assert.equal(outputGlobalLastGenerateAt(), 0);
  assert.equal(outputInFlightSize(), 0);
  const warnsAfterFirst = warns.length;
  assert.ok(warnsAfterFirst >= 1, '失败有一次预检告警');
  await evaluateOutputs({ ...deps, clock: () => NOW + 30_000 });
  assert.equal(attempts, 1, '返回 false 不占键，但 1 小时内不重复尝试写入');
  assert.equal(warns.length, warnsAfterFirst, '1 小时内不重复告警');
  fail = false;
  const retryAt = NOW + 3_600_000;
  await evaluateOutputs({ ...deps, clock: () => retryAt });
  assert.equal(attempts, 2, '满 1 小时重试 1 次');
  assert.equal(entries.length, 1, '重试成功恰 1 条审计');
  assert.equal((entries[0].detail as Record<string, unknown>).outputId, id);
  assert.equal((entries[0].detail as Record<string, unknown>).failureKind, 'schedule_invalid');
  const warnsAfterRetry = warns.length;
  await evaluateOutputs({ ...deps, clock: () => retryAt + 30_000 });
  await evaluateOutputs({ ...deps, clock: () => retryAt + 7_200_000 });
  assert.equal(attempts, 2, '成功后不再重复写入');
  assert.equal(entries.length, 1);
  assert.equal(warns.length, warnsAfterRetry, '成功后不再告警');
});

test('I4 deps.audit 缺失：按本进程不再补写处理，不进入逐评估重试与告警循环', async (t) => {
  const db = makeDb(t);
  addOutput(db, {
    type: 'report',
    title: '无审计装配报表',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: 'bad cron',
  });
  const warns: string[] = [];
  const deps = { db, clock: () => NOW, warn: (message: string) => warns.push(message) };
  await evaluateOutputs(deps);
  const afterFirst = warns.length;
  await evaluateOutputs({ ...deps, clock: () => NOW + 30_000 });
  await evaluateOutputs({ ...deps, clock: () => NOW + 7_200_000 });
  assert.equal(warns.length, afterFirst, 'audit 未装配不逐评估告警');
  assert.equal(warns.filter((message) => message.includes('时间表达式非法')).length, 1);
});

test('I5 恢复后再失效再记 1 条：schedule_invalid（修复到合法但未到点）', async (t) => {
  const db = makeDb(t);
  const id = addOutput(db, {
    type: 'report',
    title: '恢复报表',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: 'bad cron',
  });
  const audit = collectAudit();
  const deps = {
    db,
    clock: () => NOW,
    warn: () => undefined,
    audit: audit.writer,
  };
  await evaluateOutputs(deps);
  assert.equal(failedAudits(audit.entries, id).length, 1);
  db.prepare('UPDATE ai_workbench_outputs SET schedule = ? WHERE id = ?').run('0 0 1 1 *', id);
  const recovered = await evaluateOutputs({ ...deps, clock: () => NOW + 30_000 });
  assert.equal(recovered.generated, 0, '通过预检但未到点不生成');
  assert.equal(recovered.skipped, 0);
  assert.equal(failedAudits(audit.entries, id).length, 1, '恢复本身不新增审计');
  db.prepare('UPDATE ai_workbench_outputs SET schedule = ? WHERE id = ?').run('still bad', id);
  await evaluateOutputs({ ...deps, clock: () => NOW + 60_000 });
  assert.equal(failedAudits(audit.entries, id).length, 2, '恢复后再次失效再记 1 条');
  assert.equal(
    (failedAudits(audit.entries, id)[1].detail as Record<string, unknown>).failureKind,
    'schedule_invalid',
  );
});

test('I5 恢复后再失效再记 1 条：event_missing（事件出现即清键，未恢复不生成）', async (t) => {
  const db = makeDb(t);
  const id = addOutput(db, {
    type: 'postmortem',
    title: '恢复复盘',
    definition: { markdown: '# 复盘', sourceEventId: 5 },
  });
  const audit = collectAudit();
  const deps = {
    db,
    clock: () => NOW,
    warn: () => undefined,
    audit: audit.writer,
  };
  await evaluateOutputs(deps);
  assert.equal(failedAudits(audit.entries, id).length, 1);
  seedEvent(db, 5, 'investigating');
  const recovered = await evaluateOutputs({ ...deps, clock: () => NOW + 30_000 });
  assert.equal(recovered.generated, 0, '事件未恢复不生成');
  assert.equal(recovered.skipped, 0);
  assert.equal(failedAudits(audit.entries, id).length, 1, '事件存在即清键且不新增审计');
  db.prepare('DELETE FROM status_page_events WHERE id = 5').run();
  await evaluateOutputs({ ...deps, clock: () => NOW + 60_000 });
  assert.equal(failedAudits(audit.entries, id).length, 2, '事件再次缺失再记 1 条');
  assert.equal(
    (failedAudits(audit.entries, id)[1].detail as Record<string, unknown>).failureKind,
    'event_missing',
  );
});

test('t1 sourceEventId 七种非法形状（含超范围整数）均 invalid_definition 且不占预算、无行异常', async (t) => {
  const db = makeDb(t);
  const shapes: Array<[string, Record<string, unknown>, number]> = [
    ['缺失', { markdown: '# 复盘' }, NaN],
    ['null', { markdown: '# 复盘', sourceEventId: null }, NaN],
    ['非数字字符串', { markdown: '# 复盘', sourceEventId: '5' }, NaN],
    ['0', { markdown: '# 复盘', sourceEventId: 0 }, NaN],
    ['负数', { markdown: '# 复盘', sourceEventId: -1 }, NaN],
    ['小数', { markdown: '# 复盘', sourceEventId: 1.5 }, NaN],
    ['超安全整数 1e21', { markdown: '# 复盘', sourceEventId: 1e21 }, NaN],
    ['超 int64 2**63', { markdown: '# 复盘', sourceEventId: 2 ** 63 }, NaN],
  ];
  for (const shape of shapes) {
    shape[2] = addOutput(db, {
      type: 'postmortem',
      title: `${PREFIX}形状-${shape[0]}`,
      definition: shape[1],
    });
  }
  const audit = collectAudit();
  const warns: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const deps = {
    db,
    clock: () => NOW,
    warn: (message: string, fields?: Record<string, unknown>) => warns.push({ message, fields }),
    audit: audit.writer,
  };
  const result = await evaluateOutputs(deps);
  assert.equal(result.generated, 0);
  assert.equal(result.failed, 0, '全部按预检跳过，无行异常失败');
  assert.equal(result.skipped, shapes.length);
  assert.equal(
    warns.some((item) => item.message.includes('产出评估行异常')),
    false,
    '不出现行异常被吞且无审计路径',
  );
  assert.equal(outputGlobalDailyCount(NOW), 0);
  assert.equal(outputGlobalLastGenerateAt(), 0);
  assert.equal(outputInFlightSize(), 0);
  for (const [label, , id] of shapes) {
    assert.equal(outputDailyCountOf(id, NOW), 0, `${label} 不占单产出日预算`);
    const entries = failedAudits(audit.entries, id);
    assert.equal(entries.length, 1, `${label} 恰 1 条审计`);
    assert.equal(
      (entries[0].detail as Record<string, unknown>).failureKind,
      'invalid_definition',
      `${label} 归类 invalid_definition`,
    );
  }
  const outOfRange = shapes[6][2];
  assert.equal(
    getOutputDetailView(db, outOfRange)?.sourceEventLabel,
    null,
    '详情投影同址不渲染超范围编号',
  );
});
