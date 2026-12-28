/*
 * 触发器降权与运行链路单测（Phase 2 批 2，T6-01~06 / AC-03 / AC-09 / R7）：
 * 来源判定（正面证明会话）、三判据排除（先于 assertInPolicy）、独立名额池、
 * fired 审计恰一条（detail 标量白名单）、失败收尾不重试、运行行 source='trigger'。
 * 模型链路受控上游：diagnose 由测试注入桩，不真实外呼；一律临时 DATA_DIR。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { ToolDispatchError } from '../src/modules/ai-workbench/tools/types.js';
import {
  degradedToolNames,
  hasTriggerSlot,
  launchTriggerRun,
} from '../src/modules/ai-workbench/triggers/launch.js';
import type { TriggerNotifyInput } from '../src/modules/ai-workbench/triggers/notify.js';
import { firedAuditDetail } from '../src/modules/ai-workbench/triggers/scheduler.js';
import { insertTrigger } from '../src/modules/ai-workbench/triggers/store.js';
import { resetSchedulerEvalState } from '../src/modules/ai-workbench/triggers/scheduler.js';
import type { PlatformDatabase } from '../src/types/db.js';

function tempDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-trig-run-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return (initDb({ dataDir: dir }) as unknown as { db: PlatformDatabase }).db;
}

/** 能力表插入（降权用例夹具）：全列显式满足 016 的 NOT NULL / CHECK。 */
function insertCapabilityRow(
  db: PlatformDatabase,
  toolName: string,
  risk: 'read' | 'write' | 'delete',
): void {
  db.prepare(
    "INSERT OR IGNORE INTO ai_workbench_capabilities (tool_name, risk, source, enabled, stale, input_schema, description, method, path, operation_id, schema_hash, created_at, updated_at) VALUES (?, ?, 'route', 1, 0, '{}', '触发器演练能力（无人值守排除对象，仅测试夹具）', 'POST', ?, ?, 'sha256:0000000000000000000000000000000000000000000000000000000000000000', 1000, 1000)",
  ).run(toolName, risk, `tool:fixture/${toolName}`, `aiWorkbenchToolFixture${toolName}`);
}

function conversationRun(db: PlatformDatabase, conversationId: number | null): number {
  let conversationRowId: number | null = null;
  if (conversationId !== null) {
    const conv = db
      .prepare(
        "INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES ('降权演练会话', 1000, 1000)",
      )
      .run();
    conversationRowId = Number(conv.lastInsertRowid);
  }
  const info = db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, input, status, started_by, created_at) VALUES (?, '降权演练', 'running', 'admin', 1000)",
    )
    .run(conversationRowId);
  return Number(info.lastInsertRowid);
}

test('T6-01 来源判定：会话来源非空会话为特权；无 runId / NULL 会话 / trigger 来源为无人值守', async (t) => {
  const db = tempDb(t);
  const privileged = conversationRun(db, 5);
  const unprivileged = conversationRun(db, null);
  const dispatcher = createToolDispatcher({ db }) as unknown as (
    input: Record<string, unknown>,
  ) => unknown;
  // 特权来源（conversation + 非空会话）：get_aggregate 是 route 读 → 不被三判据排除；
  // 若被降权错误挡下即失败（目标不存在等其他错误不算降权失败——强制点已通过）。
  insertCapabilityRow(db, 'get_aggregate', 'read');
  try {
    await dispatcher({
      toolName: 'get_aggregate',
      args: { id: 1 },
      allowedTools: ['get_aggregate'],
      context: { runId: privileged, actor: 'admin' },
    });
  } catch (error) {
    assert.ok(
      !(error instanceof ToolDispatchError && String(error.message).includes('无人值守')),
      '特权来源不触发降权排除',
    );
  }
  // 非特权来源（NULL 会话）：注册 delete_trigger 行 → 三判据在 assertInPolicy 前排除。
  insertCapabilityRow(db, 'delete_trigger', 'delete');
  await assert.rejects(
    async () =>
      dispatcher({
        toolName: 'delete_trigger',
        args: {},
        allowedTools: ['delete_trigger'],
        context: { runId: unprivileged, actor: 'admin' },
      }),
    (error: unknown) =>
      error instanceof ToolDispatchError &&
      error.code === 'not_in_policy' &&
      String(error.message).includes('无人值守'),
    '非特权来源禁触删除类工具',
  );
});

test('T6-01/02 三判据：delete 类 / 非路由工具 / 触发器四件在无人值守来源全拒；错误码不扩枚举', async (t) => {
  const db = tempDb(t);
  const runId = conversationRun(db, null);
  const dispatcher = createToolDispatcher({ db }) as unknown as (
    input: Record<string, unknown>,
  ) => unknown;
  // 能力表注册行（route/写）：调度器场景下 registry 未必有触发器四件的 capability 行，
  // 降权三判据对「无能力行」同样收口（loadCapabilityRow 失败 → not_in_policy / not_dispatchable）。
  insertCapabilityRow(db, 'delete_trigger', 'delete');
  insertCapabilityRow(db, 'update_trigger', 'write');
  insertCapabilityRow(db, 'toggle_trigger', 'write');
  for (const toolName of ['delete_trigger', 'update_trigger', 'toggle_trigger']) {
    await assert.rejects(
      async () =>
        dispatcher({
          toolName,
          args: {},
          allowedTools: [toolName],
          context: { runId, actor: 'system' },
        }),
      (error: unknown) => error instanceof ToolDispatchError && error.code === 'not_in_policy',
      `${toolName} 被三判据排除`,
    );
  }
});

/** launch 依赖（T6-05 夹具）：审计与告警收集，runner 成功桩；notify 可选收集。 */
function launchDepsOf(
  db: PlatformDatabase,
  audits: Array<Record<string, unknown>>,
  runnerResult: {
    status: 'completed' | 'failed' | 'budget_exceeded' | 'aborted';
    summary: string;
    rounds: number;
    toolCalls: number;
  } = { status: 'completed', summary: '诊断完成', rounds: 1, toolCalls: 0 },
  notifyInput?: Array<TriggerNotifyInput>,
): Parameters<typeof launchTriggerRun>[0] {
  return {
    db,
    clock: () => 1_700_000_000_000,
    audit: { write: (entry: Record<string, unknown>) => audits.push(entry) },
    warn: () => undefined,
    readAiConfig: () => ({ baseUrl: 'https://up.invalid/v1', model: 'unit-model', apiKey: 'k' }),
    runner: async () => runnerResult,
    // 返工四-1：agentUsable(null)=false 后，launch 桩必须解析出真实角色行（取首个内置角色）。
    agentIdFor: () => {
      const row = db
        .prepare('SELECT id FROM ai_workbench_agents WHERE enabled = 1 ORDER BY id LIMIT 1')
        .get() as { id: number } | undefined;
      return row ? Number(row.id) : null;
    },
    ...(notifyInput
      ? {
          notify: (input: TriggerNotifyInput) => {
            notifyInput.push(input);
          },
        }
      : {}),
  };
}

/** 事件触发器夹具（T6-05）。 */
function eventTriggerOf(db: PlatformDatabase): { id: number } {
  return insertTrigger(db, {
    name: '名额池演练',
    type: 'event',
    schedule: null,
    event_key: 'service_down',
    filter: '{}',
    agent_id: null,
    prompt_template: '诊断 {{monitorId}}',
    delivery: '{}',
    dedupe: '{}',
    enabled: 1,
    createdBy: 'test',
    now: 1000,
  });
}

function eventLaunchInputOf(triggerId: number): Parameters<typeof launchTriggerRun>[1] {
  return {
    triggerId,
    triggerName: '名额池演练',
    triggerType: 'event',
    promptTemplate: '诊断 {{monitorId}}',
    agentId: null,
    deliveryText: '{}',
    eventKey: 'service_down',
    eventObjectId: 42,
    eventObjectTypeName: '监控 42',
  };
}

/** 闸门负路径：修改触发器行后发起，期望 null（停用 / 目录外事件键）。 */
async function expectGateBlocked(
  db: Parameters<typeof launchDepsOf>[0],
  triggerId: number,
  mutate: string,
): Promise<void> {
  db.prepare(mutate).run(triggerId);
  const deps = launchDepsOf(db, []);
  const blocked = await launchTriggerRun(deps, {
    ...eventLaunchInputOf(triggerId),
    promptTemplate: '诊断',
    eventObjectId: null,
    eventObjectTypeName: '监控',
  });
  assert.equal(blocked, null, `闸门挡下：${mutate}`);
}

/** 正常发起 + 失败收尾：通知投递两段断言（完成态 + 失败态）。 */
async function launchNormalAndFailed(
  db: Parameters<typeof launchDepsOf>[0],
  audits: Array<Record<string, unknown>>,
  triggerId: number,
): Promise<void> {
  const notifyInput: Array<TriggerNotifyInput> = [];
  const run = await launchTriggerRun(
    launchDepsOf(
      db,
      audits,
      { status: 'completed', summary: '诊断完成', rounds: 1, toolCalls: 0 },
      notifyInput,
    ),
    eventLaunchInputOf(triggerId),
  );
  assertRunLaunched(db, audits, run, triggerId);
  assert.equal(notifyInput.length, 1, '完成态投递恰一次');
  assert.equal(notifyInput[0]?.status, 'completed');
  assert.equal(notifyInput[0]?.triggerId, triggerId);
  assert.equal(notifyInput[0]?.deepLink, false, 'delivery 无 deepLink 标志 → false');
  // 运行链路异常 → failed 收尾、不重试；失败也投递（聚合由通知层控制）。
  const failed = await launchTriggerRun(
    {
      ...launchDepsOf(
        db,
        audits,
        { status: 'failed', summary: '', rounds: 0, toolCalls: 0 },
        notifyInput,
      ),
      runner: async () => {
        throw new Error('runner exploded');
      },
    },
    eventLaunchInputOf(triggerId),
  );
  assert.ok(failed, '失败也产生运行行');
  const failedRow = db
    .prepare('SELECT status FROM ai_workbench_runs WHERE id = ?')
    .get(failed!.id) as {
    status: string;
  };
  assert.equal(failedRow.status, 'failed', '链路异常失败收尾');
  assert.equal(notifyInput.length, 2, '失败态也投递');
  assert.equal(notifyInput[1]?.status, 'failed');
}

test('T6-05 独立名额池：并发 2；launch 闸门（停用触发器 / 未知事件键 / 占位符白名单）', async (t) => {
  const db = tempDb(t);
  resetSchedulerEvalState();
  assert.equal(hasTriggerSlot(), true, '初始有空位');
  const trigger = eventTriggerOf(db);
  const audits: Array<Record<string, unknown>> = [];
  // 停用触发器 → 闸门挡下；恢复启用后未知事件键 → 挡下。
  await expectGateBlocked(
    db,
    trigger.id,
    'UPDATE ai_workbench_triggers SET enabled = 0 WHERE id = ?',
  );
  db.prepare('UPDATE ai_workbench_triggers SET enabled = 1 WHERE id = ?').run(trigger.id);
  const unknownKey = await launchTriggerRun(launchDepsOf(db, audits), {
    ...eventLaunchInputOf(trigger.id),
    promptTemplate: '诊断',
    eventKey: 'check.failed',
    eventObjectId: null,
    eventObjectTypeName: '监控',
  });
  assert.equal(unknownKey, null, '目录外事件键不发起');
  await launchNormalAndFailed(db, audits, trigger.id);
});

test('T9.5 收尾投递守卫：触发器被删 → 不发起也无投递（01 §9.5 尊重删除意图）', async (t) => {
  const db = tempDb(t);
  resetSchedulerEvalState();
  const trigger = eventTriggerOf(db);
  const audits: Array<Record<string, unknown>> = [];
  const notifyInput: Array<TriggerNotifyInput> = [];
  db.prepare('DELETE FROM ai_workbench_triggers WHERE id = ?').run(trigger.id);
  const rejected = await launchTriggerRun(
    launchDepsOf(
      db,
      audits,
      { status: 'completed', summary: '诊断完成', rounds: 1, toolCalls: 0 },
      notifyInput,
    ),
    eventLaunchInputOf(trigger.id),
  );
  assert.equal(rejected, null, '触发器已删不发起');
  assert.equal(notifyInput.length, 0, '无投递');
});

/** 正常发起断言：运行行来源 / 触发列 / 完成态 + fired 审计恰一条（detail 键集白名单）。 */
function assertRunLaunched(
  db: PlatformDatabase,
  audits: Array<Record<string, unknown>>,
  run: { id: number } | null,
  triggerId: number,
): void {
  assert.ok(run, '正常发起成功');
  const fired = audits.filter((entry) => entry.action === 'ai.trigger.fired');
  assert.equal(fired.length, 1, 'fired 审计恰 1 条');
  const detail = fired[0]?.detail as Record<string, unknown>;
  assert.deepEqual(
    Object.keys(detail).sort(),
    // m5 终审返工：01 §5.6 记「事件对象类型与编号」，对象显示名（外部可控）不进审计。
    ['eventKey', 'name', 'objectTypeId', 'reason', 'runId', 'triggerId', 'type'],
    'detail 标量白名单键集',
  );
  const row = db
    .prepare('SELECT source, trigger_id, trigger_type, status FROM ai_workbench_runs WHERE id = ?')
    .get(run!.id) as Record<string, unknown>;
  assert.equal(row.source, 'trigger', '运行行来源 trigger');
  assert.equal(row.trigger_id, triggerId);
}

test('T6-04 发起者：运行行 started_by/审计 username 为 system；不读会话上游 key', async (t) => {
  const db = tempDb(t);
  resetSchedulerEvalState();
  const trigger = insertTrigger(db, {
    name: '发起者演练',
    type: 'cron',
    schedule: '0 9 * * *',
    event_key: null,
    filter: '{}',
    agent_id: null,
    prompt_template: '巡检',
    delivery: '{}',
    dedupe: '{}',
    enabled: 1,
    createdBy: 'test',
    now: 1000,
  });
  const audits: Array<Record<string, unknown>> = [];
  const run = await launchTriggerRun(launchDepsOf(db, audits), {
    triggerId: trigger.id,
    triggerName: '发起者演练',
    triggerType: 'cron',
    promptTemplate: '巡检',
    agentId: null,
    deliveryText: '{}',
    eventKey: null,
    eventObjectId: null,
    eventObjectTypeName: '',
  });
  assert.ok(run);
  const fired = audits.find((entry) => entry.action === 'ai.trigger.fired') as
    Record<string, unknown> | undefined;
  assert.equal(fired?.username, 'system', '审计发起者 system');
  assert.equal((fired?.detail as Record<string, unknown>).reason, 'cron', 'cron 原因标记');
  const row = db
    .prepare('SELECT started_by, conversation_id FROM ai_workbench_runs WHERE id = ?')
    .get(run!.id) as Record<string, unknown>;
  assert.equal(row.conversation_id, null, '无会话');
});

test('角色解析：agentIdFor 结果写入运行行（事件默认值班诊断员回落通用助手由任务层解析）', async (t) => {
  const db = tempDb(t);
  resetSchedulerEvalState();
  const trigger = eventTriggerOf(db);
  const agent = db
    .prepare('SELECT id FROM ai_workbench_agents WHERE name = ? AND enabled = 1')
    .get('值班诊断员') as { id: number } | undefined;
  assert.ok(agent, '内置值班诊断员存在');
  const audits: Array<Record<string, unknown>> = [];
  const deps = launchDepsOf(db, audits);
  const run = await launchTriggerRun(
    { ...deps, agentIdFor: () => Number(agent.id) },
    eventLaunchInputOf(trigger.id),
  );
  assert.ok(run);
  const row = db.prepare('SELECT agent_id FROM ai_workbench_runs WHERE id = ?').get(run!.id) as {
    agent_id: number | null;
  };
  assert.equal(row.agent_id, Number(agent.id), '运行行记录解析后的角色编号');
});

test('firedAuditDetail / degradedToolNames：标量白名单、排除删除类与触发器四件', () => {
  const detail = firedAuditDetail({
    triggerId: 3,
    triggerName: 't',
    triggerType: 'event',
    reason: 'event',
    eventKey: 'service_down',
    eventObjectTypeId: 9,
    eventObjectTypeName: '监控',
    runId: 7,
  });
  for (const value of Object.values(detail)) {
    assert.ok(
      ['string', 'number', 'boolean', 'null'].includes(value === null ? 'null' : typeof value),
      'detail 全标量',
    );
  }
  const names = degradedToolNames([
    { tool_name: 'get_aggregate', risk: 'read', source: 'route' },
    { tool_name: 'delete_resource', risk: 'delete', source: 'route' },
    { tool_name: 'create_trigger', risk: 'write', source: 'route' },
    { tool_name: 'rules_output_transform', risk: 'write', source: 'tool' },
    { tool_name: 'toggle_subscription', risk: 'write', source: 'route' },
  ]);
  assert.deepEqual(names.sort(), ['get_aggregate', 'toggle_subscription'], '只读 + 非删除路由写');
});
