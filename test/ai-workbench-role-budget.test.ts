/*
 * 角色预算执行与配置提案测试（Phase 4 批 4）：
 * AC-08 会话发起拒绝（429、固定文案、details、审计、零名额、未配置零查询、0 限额、
 *       周期重置、非法值 fail-open、不受全局执行开关影响）；AC-09 在途不中断、
 *       触发器闸门在占名额前、限频审计、last_fired_at 回滚；AC-10 update_role_budget
 *       提案 dryRun / CAS / 执行 / 保真四维与未知键 / 清除 / 非法 / 冲突 / 已停用备注。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createAiWorkbenchService } from '../src/modules/ai-workbench/service.js';
import type { RequestActor } from '../src/modules/ai-workbench/service.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { createWriteToolPort } from '../src/modules/ai-workbench/tools/write-tools.js';
import { createProposalAdminService } from '../src/modules/ai-workbench/proposals/service.js';
import { createProposalDomains } from '../src/modules/ai-workbench/proposals/domains.js';
import { getProposal } from '../src/modules/ai-workbench/proposals/state.js';
import {
  BUDGET_WRITE_TOOL_DESCRIPTIONS,
  BUDGET_WRITE_TOOL_INPUT_SCHEMAS,
  BUDGET_WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/budget-write-schemas.js';
import {
  evaluateAgentBudget,
  evaluateAgentBudgetLimits,
  parseAgentBudgetPolicy,
  readAgentBudgetUsage,
  resetTriggerBudgetAuditState,
} from '../src/modules/ai-workbench/runtime/agent-budget.js';
import { checkTriggerAgentBudget } from '../src/modules/ai-workbench/triggers/agent-budget-gate.js';
import { launchTriggerRun } from '../src/modules/ai-workbench/triggers/launch.js';
import {
  evaluateEvent,
  evaluateSchedule,
  resetSchedulerEvalState,
  SCHEDULER_ENABLED_SETTING_KEY,
} from '../src/modules/ai-workbench/triggers/scheduler.js';
import { insertTrigger } from '../src/modules/ai-workbench/triggers/store.js';
import { hasTriggerSlot } from '../src/modules/ai-workbench/triggers/launch.js';
import { budgetPeriodRange, beijingDayKey } from '../src/shared/ai/budget-config.js';
import { sendMessageError } from '../src/http/fastify/routes/ai-workbench-message-helpers.js';
import { normalizeDetails } from '../src/http/fastify/error-details.js';
import { ERROR_MESSAGES } from '../src/http/fastify/errors.js';
import { createB3aApp, closeB3a, inject, setupAdmin } from './helpers/b3a-app.ts';
import {
  BUDGET_PREFIX,
  agentIdByName,
  seedUsageCounter,
  setAgentBudgetPolicy,
} from './helpers/budget-fixtures.ts';
import type { PlatformDatabase } from '../src/types/db.js';
import type { ProposalExecutorDeps } from '../src/modules/ai-workbench/proposals/executors.js';

type Row = Record<string, unknown>;
const NOW = Date.UTC(2026, 11, 30, 4, 0, 0); // 北京时间 2026-12-30 12:00
const DAY = 24 * 60 * 60_000;
const ACTOR: RequestActor = { username: 'admin', ip: '127.0.0.1', requestId: 'req-role-budget' };
const SCHEMA_HASH = 'd'.repeat(64);

function makeTempDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b4r-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db as unknown as PlatformDatabase;
}

function fakeCompletion(): Promise<unknown> {
  return Promise.resolve({
    status: 200,
    ok: true,
    text: async () =>
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: '完成' } }],
        usage: { prompt_tokens: 20, completion_tokens: 10 },
      }),
    clone: () => ({ body: null }),
  });
}

function countRows(db: PlatformDatabase, table: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
}

interface RunHarness {
  db: PlatformDatabase;
  service: ReturnType<typeof createAiWorkbenchService>;
  audit: Row[];
  calls: Row[];
  clock: { now: number };
  conversationId: number;
}

function makeRunHarness(
  t: { after(fn: () => unknown): unknown },
  options: { fetchImpl?: () => Promise<unknown> } = {},
): RunHarness {
  const db = makeTempDb(t);
  const audit: Row[] = [];
  const calls: Row[] = [];
  const clock = { now: NOW };
  const service = createAiWorkbenchService({
    db,
    audit: { write: (entry: Row) => void audit.push(entry) },
    readAiConfig: () => ({
      baseUrl: 'https://upstream.invalid/v1',
      model: 'unit-model',
      apiKey: 'unit-test-key',
    }),
    callTool: async () => ({ ok: true }),
    fetchImpl: () => {
      calls.push({ at: clock.now });
      return (options.fetchImpl ?? fakeCompletion)();
    },
    now: () => clock.now,
    warn: () => {},
  });
  const conversation = service.createConversation({ title: `${BUDGET_PREFIX}会话` });
  return { db, service, audit, calls, clock, conversationId: conversation.id };
}

function setSetting(db: PlatformDatabase, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

function seedRoleUsage(
  db: PlatformDatabase,
  agentId: number,
  dayTokens: number,
  monthTokens = 0,
): void {
  const day = budgetPeriodRange('day', NOW);
  const month = budgetPeriodRange('month', NOW);
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: agentId,
    periodType: 'day',
    periodKey: day.key,
    tokensIn: dayTokens,
  });
  if (monthTokens > 0) {
    seedUsageCounter(db, {
      scopeType: 'workbench',
      scopeId: agentId,
      periodType: 'month',
      periodKey: month.key,
      tokensIn: monthTokens,
    });
  }
}

async function waitRunSettled(db: PlatformDatabase, runId: number): Promise<Row> {
  for (let i = 0; i < 400; i += 1) {
    const row = db
      .prepare('SELECT * FROM ai_workbench_runs WHERE id = ?')
      .get(runId) as unknown as Row;
    if (row?.status !== 'running') return row;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('运行未在预期时间内结束');
}

/* ------------------- AC-08 会话发起拒绝 ------------------- */

function assertBudgetError(result: unknown, period: string, limit: number, used: number): void {
  const value = result as { error?: string; budget?: Row };
  assert.equal(value.error, 'agent_budget_exceeded');
  const budget = value.budget as Row;
  assert.equal(budget.period, period);
  assert.equal(budget.limit, limit);
  assert.equal(budget.used, used);
  assert.match(String(budget.resetAt), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
}

test('AC-08：日预算超限拒绝且不建运行/不占名额/写审计，全局执行开关关闭仍生效', (t) => {
  const h = makeRunHarness(t);
  const agentId = agentIdByName(h.db, '通用助手');
  setAgentBudgetPolicy(h.db, agentId, {
    rounds: 8,
    toolCalls: 20,
    dailyTokens: 1000,
    monthlyTokens: 5000,
  });
  seedRoleUsage(h.db, agentId, 1200);
  setSetting(h.db, 'ai_budget_enforcement', '0');
  const before = {
    runs: countRows(h.db, 'ai_workbench_runs'),
    messages: countRows(h.db, 'ai_workbench_messages'),
  };
  const result = h.service.sendMessage(
    h.conversationId,
    { content: '诊断预算', agent: '通用助手' },
    ACTOR,
  );
  assertBudgetError(result, 'day', 1000, 1200);
  const budget = (result as { budget: Row }).budget;
  assert.equal(budget.resetAt, new Date(budgetPeriodRange('day', NOW).resetAtMs).toISOString());
  assert.equal(countRows(h.db, 'ai_workbench_runs'), before.runs, '不建运行');
  assert.equal(countRows(h.db, 'ai_workbench_messages'), before.messages, '不插入消息');
  assert.equal(h.calls.length, 0, '不调用模型');
  const audit = h.audit.find(
    (entry) => entry.action === 'ai.run.budget_exceeded',
  ) as unknown as Row;
  assert.equal(audit.targetType, 'ai_agent');
  assert.equal(audit.targetId, agentId);
  assert.equal(audit.targetName, `角色 #${agentId}`);
  assert.deepEqual(audit.detail, {
    stage: 'launch',
    agentId,
    period: 'day',
    limit: 1000,
    used: 1200,
    source: 'conversation',
  });
  assert.equal(audit.username, 'admin');
  assert.equal(audit.ip, '127.0.0.1');
  assert.equal(audit.requestId, 'req-role-budget');
  assert.equal(JSON.stringify(h.audit).includes('dailyTokens'), false, '审计不含配置键名');
  // 再次发起仍拒绝（未占名额，无 session_active / 无运行行）
  const again = h.service.sendMessage(
    h.conversationId,
    { content: '再试', agent: '通用助手' },
    ACTOR,
  );
  assertBudgetError(again, 'day', 1000, 1200);
  assert.equal(countRows(h.db, 'ai_workbench_runs'), before.runs);
});

test('AC-08：月预算超限、日优先与 0 限额', (t) => {
  const h = makeRunHarness(t);
  const agentId = agentIdByName(h.db, '通用助手');
  seedRoleUsage(h.db, agentId, 100, 600);
  setAgentBudgetPolicy(h.db, agentId, { dailyTokens: null, monthlyTokens: 500 });
  const month = h.service.sendMessage(
    h.conversationId,
    { content: '月超', agent: '通用助手' },
    ACTOR,
  );
  assertBudgetError(month, 'month', 500, 600);
  assert.equal(
    (month as { budget: Row }).budget.resetAt,
    new Date(budgetPeriodRange('month', NOW).resetAtMs).toISOString(),
  );
  setAgentBudgetPolicy(h.db, agentId, { dailyTokens: 50, monthlyTokens: 500 });
  assertBudgetError(
    h.service.sendMessage(h.conversationId, { content: '都超', agent: '通用助手' }, ACTOR),
    'day',
    50,
    100,
  );
  setAgentBudgetPolicy(h.db, agentId, { dailyTokens: 0 });
  assertBudgetError(
    h.service.sendMessage(h.conversationId, { content: '零', agent: '通用助手' }, ACTOR),
    'day',
    0,
    100,
  );
});

test('AC-08：非法/缺省策略 fail-open 与边界纯函数', (t) => {
  const h = makeRunHarness(t);
  const agentId = agentIdByName(h.db, '通用助手');
  for (const policy of [
    { rounds: 8, toolCalls: 20 },
    { dailyTokens: -1, monthlyTokens: 1.5 },
    { dailyTokens: 1_000_000_001 },
    { dailyTokens: '100' },
    { monthlyTokens: null },
    'not-json',
    '',
    '   ',
  ]) {
    assert.equal(evaluateAgentBudget(h.db, agentId, policy, NOW), null, JSON.stringify(policy));
  }
  const parsed = parseAgentBudgetPolicy('{"dailyTokens":0,"monthlyTokens":1000}');
  assert.equal(parsed.dailyTokens, 0);
  assert.equal(parsed.monthlyTokens, 1000);
  for (const blank of ['broken', '', '   ']) {
    const bad = parseAgentBudgetPolicy(blank);
    assert.equal(bad.raw, null, JSON.stringify(blank));
    assert.equal(bad.dailyTokens, null);
    assert.equal(bad.monthlyTokens, null);
  }
  assert.equal(
    evaluateAgentBudgetLimits(
      { dailyTokens: 10, monthlyTokens: 20 },
      { dayUsed: 9, monthUsed: 10 },
      NOW,
    ),
    null,
  );
  assert.equal(
    evaluateAgentBudgetLimits(
      { dailyTokens: 10, monthlyTokens: 20 },
      { dayUsed: 10, monthUsed: 0 },
      NOW,
    )?.period,
    'day',
  );
  assert.equal(
    evaluateAgentBudgetLimits(
      { dailyTokens: null, monthlyTokens: 20 },
      { dayUsed: 99, monthUsed: 20 },
      NOW,
    )?.period,
    'month',
  );
});

test('AC-08：未配置时零额外查询；跨日重置后允许发起；周期读数只读 workbench 计数', (t) => {
  const h = makeRunHarness(t);
  const agentId = agentIdByName(h.db, '通用助手');
  setAgentBudgetPolicy(h.db, agentId, { rounds: 8, toolCalls: 20 });
  const original = h.db.prepare.bind(h.db);
  const sqls: string[] = [];
  h.db.prepare = ((sql: string) => {
    sqls.push(sql);
    return original(sql);
  }) as PlatformDatabase['prepare'];
  assert.equal(evaluateAgentBudget(h.db, agentId, '{"rounds":8}', NOW), null);
  assert.equal(
    sqls.some((sql) => /FROM ai_usage_counters/.test(sql)),
    false,
    '未配置不查计数表',
  );
  sqls.length = 0;
  evaluateAgentBudget(h.db, agentId, '{"dailyTokens":100}', NOW);
  assert.equal(
    sqls.filter((sql) => /FROM ai_usage_counters/.test(sql)).length,
    1,
    '配置后恰一次计数查询',
  );
  h.db.prepare = original;
  // 跨日：今日写满 → 拒绝；次日读取新日键 → 允许发起
  setAgentBudgetPolicy(h.db, agentId, { dailyTokens: 100 });
  seedRoleUsage(h.db, agentId, 100);
  assertBudgetError(
    h.service.sendMessage(h.conversationId, { content: '当天满', agent: '通用助手' }, ACTOR),
    'day',
    100,
    100,
  );
  h.clock.now = NOW + DAY; // 次日 12:00
  const day2 = budgetPeriodRange('day', h.clock.now).key;
  assert.notEqual(day2, beijingDayKey(NOW));
  assert.deepEqual(readAgentBudgetUsage(h.db, agentId, h.clock.now), { dayUsed: 0, monthUsed: 0 });
  const started = h.service.sendMessage(
    h.conversationId,
    { content: '次日', agent: '通用助手' },
    ACTOR,
  );
  assert.equal('run' in started, true, `次日应允许：${JSON.stringify(started)}`);
  const run = (started as { run: { id: number } }).run;
  return waitRunSettled(h.db, run.id).then((row) => {
    assert.equal(row.status, 'completed');
  });
});

/* ------------------- AC-09 在途 / 触发器闸门 ------------------- */

test('AC-09：在途运行不因角色预算调整/超限被中断', async (t) => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = makeRunHarness(t, {
    fetchImpl: async () => {
      await gate;
      return fakeCompletion();
    },
  });
  const agentId = agentIdByName(h.db, '通用助手');
  setAgentBudgetPolicy(h.db, agentId, { rounds: 8, toolCalls: 20, dailyTokens: 1000 });
  const started = h.service.sendMessage(
    h.conversationId,
    { content: '在途', agent: '通用助手' },
    ACTOR,
  );
  assert.equal('run' in started, true, JSON.stringify(started));
  const runId = (started as { run: { id: number } }).run.id;
  // 在途期间把预算降到低于已用（再构造当前周期已用 > 新上限）
  seedRoleUsage(h.db, agentId, 5000);
  setAgentBudgetPolicy(h.db, agentId, { rounds: 8, toolCalls: 20, dailyTokens: 10 });
  assert.equal(
    (h.db.prepare('SELECT status FROM ai_workbench_runs WHERE id = ?').get(runId) as unknown as Row)
      .status,
    'running',
  );
  // 新运行（另一会话）被拒绝，但在途运行正常完成
  const other = h.service.createConversation({ title: `${BUDGET_PREFIX}另一会话` });
  assertBudgetError(
    h.service.sendMessage(other.id, { content: '新运行', agent: '通用助手' }, ACTOR),
    'day',
    10,
    5000,
  );
  release?.();
  const done = await waitRunSettled(h.db, runId);
  assert.equal(done.status, 'completed');
});

function makeTriggerDeps(
  db: PlatformDatabase,
  audit: Row[],
  clock: { now: number },
  runnerCalls: Row[],
  warn: string[],
) {
  const agentId = agentIdByName(db, '通用助手');
  return {
    db,
    clock: () => clock.now,
    audit: { write: (entry: Row) => void audit.push(entry) },
    warn: (message: string) => void warn.push(message),
    readAiConfig: () => ({
      baseUrl: 'https://upstream.invalid/v1',
      model: 'unit-model',
      apiKey: 'unit-test-key',
    }),
    agentIdFor: () => agentId,
    runner: async (input: Row) => {
      runnerCalls.push(input);
      return { status: 'completed' as const, summary: '完成', rounds: 1, toolCalls: 0 };
    },
  };
}

function seedTriggerWorld(t: { after(fn: () => unknown): unknown }): {
  db: PlatformDatabase;
  agentId: number;
  triggerId: number;
  audit: Row[];
  clock: { now: number };
  runnerCalls: Row[];
  warns: string[];
  input: Row;
} {
  const db = makeTempDb(t);
  const agentId = agentIdByName(db, '通用助手');
  setAgentBudgetPolicy(db, agentId, { dailyTokens: 100 });
  seedRoleUsage(db, agentId, 150);
  const audit: Row[] = [];
  const clock = { now: NOW };
  const runnerCalls: Row[] = [];
  const warns: string[] = [];
  const trigger = insertTrigger(db, {
    name: `${BUDGET_PREFIX}预算闸门`,
    type: 'cron',
    schedule: '0 9 * * *',
    event_key: null,
    filter: '{}',
    agent_id: agentId,
    prompt_template: '巡检',
    delivery: '{}',
    dedupe: '{}',
    enabled: 1,
    createdBy: 'test',
    now: NOW,
  });
  const input: Row = {
    triggerId: trigger.id,
    triggerName: `${BUDGET_PREFIX}预算闸门`,
    triggerType: 'cron',
    promptTemplate: '巡检',
    agentId,
    deliveryText: '{}',
    eventKey: null,
    eventObjectId: null,
    eventObjectTypeName: '',
  };
  return { db, agentId, triggerId: trigger.id, audit, clock, runnerCalls, warns, input };
}

test('AC-09：触发器闸门在占名额前拒绝，不落运行/fired 审计且审计限频', async (t) => {
  resetTriggerBudgetAuditState();
  resetSchedulerEvalState();
  const w = seedTriggerWorld(t);
  const deps = makeTriggerDeps(w.db, w.audit, w.clock, w.runnerCalls, w.warns);
  const first = await launchTriggerRun(deps, w.input as never);
  assert.equal(first, null);
  assert.equal(countRows(w.db, 'ai_workbench_runs'), 0);
  assert.equal(
    w.audit.some((entry) => entry.action === 'ai_trigger.fired'),
    false,
  );
  assert.equal(hasTriggerSlot(), true, '未占名额');
  assert.equal(w.runnerCalls.length, 0);
  const budgetAudits = w.audit.filter((entry) => entry.action === 'ai.run.budget_exceeded');
  assert.equal(budgetAudits.length, 1);
  assert.equal(budgetAudits[0].targetType, 'ai_agent');
  assert.equal(budgetAudits[0].targetName, `角色 #${w.agentId}`);
  assert.deepEqual(budgetAudits[0].detail, {
    stage: 'launch',
    agentId: w.agentId,
    period: 'day',
    limit: 100,
    used: 150,
    source: 'trigger',
  });
  assert.equal(budgetAudits[0].username, 'system');
  const second = await launchTriggerRun(deps, w.input as never);
  assert.equal(second, null);
  assert.equal(
    w.audit.filter((entry) => entry.action === 'ai.run.budget_exceeded').length,
    1,
    '同周期进程内限频 1 条',
  );
  assert.equal(hasTriggerSlot(), true);
  const brokenDb = {
    prepare: () => {
      throw new Error('boom');
    },
  } as unknown as PlatformDatabase;
  const gateWarn: string[] = [];
  assert.equal(
    checkTriggerAgentBudget(
      { db: brokenDb, clock: () => NOW, warn: (m) => gateWarn.push(m) },
      w.agentId,
      1,
    ),
    null,
  );
  assert.equal(gateWarn.length, 1);
});

test('AC-09：调度器 cron 路径闸门拒绝回滚 last_fired_at，零运行行；新周期可再写审计', async (t) => {
  resetTriggerBudgetAuditState();
  resetSchedulerEvalState();
  const w = seedTriggerWorld(t);
  setSetting(w.db, SCHEDULER_ENABLED_SETTING_KEY, '1');
  let nextAudit: Row[] = [];
  const schedulerDeps = {
    db: w.db,
    clock: () => w.clock.now,
    launch: (raw: Row) =>
      launchTriggerRun(makeTriggerDeps(w.db, nextAudit, w.clock, w.runnerCalls, w.warns), {
        ...(w.input as object),
        promptTemplate: String(raw.prompt ?? '巡检'),
      } as never),
    warn: () => {},
  };
  // 首次评估建立游标；第二次命中触发点（北京时间 2026-06-01 09:00）
  w.clock.now = new Date('2026-06-01T08:30:00+08:00').getTime();
  assert.equal(evaluateSchedule(schedulerDeps).fired, 0);
  const juneDay = budgetPeriodRange('day', w.clock.now).key;
  seedUsageCounter(w.db, {
    scopeType: 'workbench',
    scopeId: w.agentId,
    periodType: 'day',
    periodKey: juneDay,
    tokensIn: 200,
  });
  w.clock.now = new Date('2026-06-01T10:00:00+08:00').getTime();
  assert.equal(evaluateSchedule(schedulerDeps).fired, 1, '仲裁先行占位，fired 计数为 1');
  await waitLastFiredCleared(w.db, w.triggerId);
  const lastFired = (
    w.db
      .prepare('SELECT last_fired_at FROM ai_workbench_triggers WHERE id = ?')
      .get(w.triggerId) as unknown as Row
  ).last_fired_at;
  assert.equal(lastFired, null, '闸门拒绝后 last_fired_at 原子回滚');
  assert.equal(countRows(w.db, 'ai_workbench_runs'), 0);
  assert.equal(w.runnerCalls.length, 0);
  assert.equal(nextAudit.filter((entry) => entry.action === 'ai.run.budget_exceeded').length, 1);
  // 新周期（次日）可再写一条
  resetTriggerBudgetAuditState();
  nextAudit = [];
  const nextDay = budgetPeriodRange('day', w.clock.now + DAY).key;
  seedUsageCounter(w.db, {
    scopeType: 'workbench',
    scopeId: w.agentId,
    periodType: 'day',
    periodKey: nextDay,
    tokensIn: 200,
  });
  w.clock.now = w.clock.now + DAY;
  const again = await launchTriggerRun(
    makeTriggerDeps(w.db, nextAudit, w.clock, w.runnerCalls, w.warns),
    w.input as never,
  );
  assert.equal(again, null);
  assert.equal(nextAudit.filter((entry) => entry.action === 'ai.run.budget_exceeded').length, 1);
});

/* ------------------- AC-08 HTTP 429 / 错误细节 ------------------- */

function assertMessageErrorHelper(resetAt: string): void {
  let caught: unknown;
  try {
    sendMessageError({
      error: 'agent_budget_exceeded',
      budget: { period: 'day', limit: 1000, used: 1200, resetAt },
    });
  } catch (err) {
    caught = err;
  }
  const error = caught as { status?: number; extra?: { code?: string; details?: Row } };
  assert.equal(error.status, 429);
  assert.equal(error.extra?.code, 'agent_budget_exceeded');
  assert.deepEqual(error.extra?.details, { period: 'day', limit: 1000, used: 1200, resetAt });
  assert.equal(ERROR_MESSAGES.agent_budget_exceeded, '该角色的预算用尽，可调整预算后再试');
  assert.deepEqual(
    normalizeDetails('agent_budget_exceeded', {
      period: 'day',
      limit: 10,
      used: 10,
      resetAt,
      extra: 'x',
    }),
    { period: 'day', limit: 10, used: 10, resetAt },
  );
  for (const bad of [
    { period: 'week', limit: 10, used: 10, resetAt },
    { period: 'day', limit: -1, used: 10, resetAt },
    { period: 'day', limit: 10, used: 10, resetAt: 'bad' },
  ]) {
    assert.equal(normalizeDetails('agent_budget_exceeded', bad), null);
  }
}

test('AC-08：sendMessageError 429/固定文案/details 白名单与 HTTP 路由映射', async (t) => {
  const resetAt = new Date(budgetPeriodRange('day', NOW).resetAtMs).toISOString();
  assertMessageErrorHelper(resetAt);
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { cookie } = await setupAdmin(context.app);
  const admin = inject(context.app, cookie);
  const created = await admin('POST', '/api/v1/ai-workbench/conversations', {
    title: `${BUDGET_PREFIX}HTTP会话`,
  });
  const conversationId = (created.json() as { data: { id: number } }).data.id;
  const services = (
    context.app as unknown as { services: { aiWorkbench: { sendMessage: unknown } } }
  ).services;
  services.aiWorkbench.sendMessage = () => ({
    error: 'agent_budget_exceeded',
    budget: { period: 'day', limit: 1000, used: 1200, resetAt },
  });
  const response = await admin(
    'POST',
    `/api/v1/ai-workbench/conversations/${conversationId}/messages`,
    {
      content: `${BUDGET_PREFIX}预算拒绝`,
      agent: '通用助手',
    },
  );
  assert.equal(response.statusCode, 429);
  assert.match(String(response.headers['cache-control']), /no-store/);
  const body = response.json() as { error: { code: string; message: string; details: Row } };
  assert.equal(body.error.code, 'agent_budget_exceeded');
  assert.equal(body.error.message, '该角色的预算用尽，可调整预算后再试');
  assert.deepEqual(body.error.details, { period: 'day', limit: 1000, used: 1200, resetAt });
});

/* ------------------- AC-10 角色预算提案 ------------------- */

interface RoleProposalFixture {
  db: PlatformDatabase;
  agentId: number;
  disabledAgentId: number;
  badAgentId: number;
  urlAgentId: number;
  audit: Row[];
  dispatcher: ReturnType<typeof createToolDispatcher>;
  dispatch(args: Row): Promise<Row>;
  approve(id: number): Promise<Row>;
}

function seedRoleCapability(db: PlatformDatabase): void {
  const op = BUDGET_WRITE_TOOL_OPERATIONS.update_role_budget;
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
      (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
       enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES ('update_role_budget', ?, ?, ?, ?, ?, 'write', 1, 1, '[]', 'tool', ?, 0, ?, ?)`,
  ).run(
    op.operationId,
    op.method,
    op.path,
    BUDGET_WRITE_TOOL_DESCRIPTIONS.update_role_budget,
    JSON.stringify(BUDGET_WRITE_TOOL_INPUT_SCHEMAS.update_role_budget),
    SCHEMA_HASH,
    NOW,
    NOW,
  );
}

function insertCustomAgent(
  db: PlatformDatabase,
  name: string,
  budgetPolicy: string,
  enabled = 1,
): number {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_agents
       (name, builtin, system_prompt, budget_policy, enabled, revision, created_at, updated_at)
     VALUES (?, 0, '角色提示词占位', ?, ?, 1, ?, ?)`,
    )
    .run(name, budgetPolicy, enabled, NOW, NOW) as { lastInsertRowid: number | bigint };
  return Number(info.lastInsertRowid);
}

function roleDomainDepsStub(db: PlatformDatabase): Record<string, unknown> {
  return {
    db,
    resourcesNormalizeDeps: null,
    resourcesWrite: { create: () => null, update: () => null, remove: () => null },
    aggregates: {
      setEnabled: () => null,
      aiBudgetUpdate: () => null,
      remove: () => null,
      findInternalById: () => null,
    },
    subscriptions: {
      update: async () => null,
      setEnabled: async () => null,
      remove: async () => null,
      findNameById: () => null,
    },
    monitors: { create: async () => null, update: async () => null, setEnabled: async () => null },
    maintenance: { create: () => null },
    statusEvents: { create: () => null },
    monitorIdsNow: () => new Set<number>(),
    groupsNow: () => new Set<string>(),
    now: () => NOW,
  };
}

function roleExecutorOf(db: PlatformDatabase, audit: Row[]): ProposalExecutorDeps {
  return {
    db,
    audit: {
      write: (entry: Row) => {
        audit.push(entry);
        return true;
      },
    },
    warn: () => {},
    now: () => NOW,
    domains: createProposalDomains(roleDomainDepsStub(db) as never),
    reloadCapability: (toolName: string) =>
      db
        .prepare(
          'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
        )
        .get(toolName) as
        { enabled: number; stale: number; schema_hash: string; input_schema: string } | undefined,
  };
}

function seedRoleProposalAgents(db: PlatformDatabase): {
  agentId: number;
  disabledAgentId: number;
  badAgentId: number;
  urlAgentId: number;
} {
  const agentId = agentIdByName(db, '通用助手');
  setAgentBudgetPolicy(db, agentId, {
    rounds: 8,
    toolCalls: 20,
    durationSeconds: 240,
    maxTokens: 150000,
    customFlag: 'keep-me',
  });
  db.prepare('UPDATE ai_workbench_agents SET revision = 1, updated_at = 0 WHERE id = ?').run(
    agentId,
  );
  const disabledAgentId = insertCustomAgent(
    db,
    `${BUDGET_PREFIX}停用角色`,
    JSON.stringify({ rounds: 4, dailyTokens: 100, extra: { nested: true } }),
    0,
  );
  const badAgentId = insertCustomAgent(db, `${BUDGET_PREFIX}坏配置角色`, '{broken-json');
  const urlAgentId = insertCustomAgent(
    db,
    'https://leak.example.test/role',
    JSON.stringify({ rounds: 2 }),
  );
  return { agentId, disabledAgentId, badAgentId, urlAgentId };
}

function seedRoleRun(db: PlatformDatabase): number {
  const conv = db
    .prepare(
      "INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES ('角色预算会话', ?, ?)",
    )
    .run(NOW, NOW) as { lastInsertRowid: number | bigint };
  const run = db
    .prepare(
      `INSERT INTO ai_workbench_runs
       (conversation_id, source, agent_id, agent_reason, status, input, title, model,
        started_by, started_at, created_at)
     VALUES (?, 'conversation', NULL, 'auto', 'running', '调预算', '运行', 'm', 'admin', ?, ?)`,
    )
    .run(Number(conv.lastInsertRowid), NOW, NOW) as { lastInsertRowid: number | bigint };
  return Number(run.lastInsertRowid);
}

function makeRoleProposalFixture(t: { after(fn: () => unknown): unknown }): RoleProposalFixture {
  const db = makeTempDb(t);
  seedRoleCapability(db);
  const ids = seedRoleProposalAgents(db);
  const audit: Row[] = [];
  const executor = roleExecutorOf(db, audit);
  const dispatcher = createToolDispatcher({
    db,
    clock: () => NOW,
    writeTools: createWriteToolPort(executor),
  });
  const service = createProposalAdminService({
    db,
    audit: executor.audit,
    now: () => NOW,
    warn: () => {},
    executor,
  });
  const runId = seedRoleRun(db);
  const dispatch = (args: Row) =>
    dispatcher({
      toolName: 'update_role_budget',
      args,
      allowedTools: ['update_role_budget'],
      signal: new AbortController().signal,
      context: { runId, actor: 'admin' },
    }) as Promise<Row>;
  const approve = async (id: number) => {
    const row = getProposal(db, id) as unknown as Row;
    const result = (await service.approve(
      id,
      { proposalRevision: Number(row.proposal_revision), confirm: true },
      { username: 'admin' },
    )) as { data: Row };
    return result.data;
  };
  return { db, ...ids, audit, dispatcher, dispatch, approve };
}

function policyRow(db: PlatformDatabase, agentId: number): Row {
  return db
    .prepare(
      'SELECT budget_policy, revision, updated_at, enabled FROM ai_workbench_agents WHERE id = ?',
    )
    .get(agentId) as unknown as Row;
}

test('AC-10：update_role_budget 设置上限、保留四维/未知键、CAS 与审计', async (t) => {
  const f = makeRoleProposalFixture(t);
  seedRoleUsage(f.db, f.agentId, 400, 900);
  const before = policyRow(f.db, f.agentId);
  const created = await f.dispatch({
    agentId: f.agentId,
    expectedRevision: 99, // 模型带来的版本号不生效，执行用提案行记录
    body: { dailyTokens: 500000, monthlyTokens: 2000000 },
  });
  const proposal = created.proposal as Row;
  assert.equal(proposal.kind, 'config');
  assert.equal(proposal.risk, 'write');
  assert.equal(proposal.elevated, true);
  assert.equal(proposal.status, 'awaiting_approval');
  assert.match(String(proposal.title), /调整角色预算/);
  assert.ok(String(proposal.title).includes('通用助手'));
  const row = getProposal(f.db, proposal.id as number) as unknown as Row;
  assert.equal(row.target_type, 'ai_agent');
  assert.equal(row.target_id, String(f.agentId));
  assert.equal(row.target_revision, 1);
  assert.ok(
    typeof row.target_fingerprint === 'string' && String(row.target_fingerprint).length === 64,
  );
  assert.deepEqual(JSON.parse(String(row.diff_json)), {
    before: { dailyTokens: null, monthlyTokens: null },
    after: { dailyTokens: 500000, monthlyTokens: 2000000 },
    current: { dayUsedTokens: 400, monthUsedTokens: 900 },
  });
  assert.ok(String(row.summary).includes('只影响之后的新运行，在途运行不受影响'));
  assert.ok(
    String(row.summary).includes('执行后立即生效；系统不自动恢复；恢复需再次提案或到管理端操作'),
  );
  const payload = JSON.parse(String(row.payload)) as unknown as Row;
  assert.equal(payload.expectedRevision, 99, '模型入参进入 payload，执行时由提案行版本覆盖');
  assert.deepEqual(policyRow(f.db, f.agentId), before, 'dryRun 零副作用');
  await assertRoleBudgetApproved(f, proposal);
});

async function assertRoleBudgetApproved(f: RoleProposalFixture, proposal: Row): Promise<void> {
  const approved = await f.approve(proposal.id as number);
  assert.equal(approved.status, 'completed');
  const after = policyRow(f.db, f.agentId);
  assert.equal(after.revision, 2);
  assert.equal(after.updated_at, NOW);
  const policy = JSON.parse(String(after.budget_policy)) as unknown as Row;
  assert.equal(policy.dailyTokens, 500000);
  assert.equal(policy.monthlyTokens, 2000000);
  assert.equal(policy.rounds, 8);
  assert.equal(policy.toolCalls, 20);
  assert.equal(policy.durationSeconds, 240);
  assert.equal(policy.maxTokens, 150000);
  assert.equal(policy.customFlag, 'keep-me', '未知键保留');
  const domainAudit = f.audit.find(
    (entry) => entry.action === 'ai.agent.budget_update',
  ) as unknown as Row;
  assert.equal(domainAudit.targetType, 'ai_agent');
  assert.equal(domainAudit.targetId, f.agentId);
  assert.equal(domainAudit.targetName, '通用助手');
  assert.deepEqual(domainAudit.detail, {
    agentId: f.agentId,
    dailyTokens: 500000,
    monthlyTokens: 2000000,
    via: 'ai_proposal',
    proposal: proposal.number,
  });
}

test('AC-10：清除两键保留四维与未知键、设置 0 合法、可选版本缺省补 null', async (t) => {
  const f = makeRoleProposalFixture(t);
  setAgentBudgetPolicy(f.db, f.agentId, {
    rounds: 8,
    toolCalls: 20,
    durationSeconds: 240,
    maxTokens: 150000,
    dailyTokens: 10,
    monthlyTokens: 20,
    customFlag: 'keep-me',
  });
  const cleared = await f.dispatch({
    agentId: f.agentId,
    body: { clearDaily: true, clearMonthly: true },
  });
  const clearedRow = getProposal(f.db, (cleared.proposal as Row).id as number) as unknown as Row;
  assert.equal(JSON.parse(String(clearedRow.payload)).expectedRevision, null);
  assert.equal((await f.approve((cleared.proposal as Row).id as number)).status, 'completed');
  const clearedPolicy = JSON.parse(
    String(policyRow(f.db, f.agentId).budget_policy),
  ) as unknown as Row;
  assert.equal('dailyTokens' in clearedPolicy, false);
  assert.equal('monthlyTokens' in clearedPolicy, false);
  assert.equal(clearedPolicy.rounds, 8);
  assert.equal(clearedPolicy.toolCalls, 20);
  assert.equal(clearedPolicy.customFlag, 'keep-me');
  const zero = await f.dispatch({ agentId: f.agentId, body: { dailyTokens: 0 } });
  assert.equal((await f.approve((zero.proposal as Row).id as number)).status, 'completed');
  assert.equal(JSON.parse(String(policyRow(f.db, f.agentId).budget_policy)).dailyTokens, 0);
});

test('AC-06：update_role_budget 边界 0 / 1,000,000,000 接受并落库，1,000,000,001 拒绝', async (t) => {
  const f = makeRoleProposalFixture(t);
  const created = await f.dispatch({
    agentId: f.agentId,
    body: { dailyTokens: 1_000_000_000, monthlyTokens: 0 },
  });
  assert.equal((await f.approve((created.proposal as Row).id as number)).status, 'completed');
  const policy = JSON.parse(String(policyRow(f.db, f.agentId).budget_policy)) as unknown as Row;
  assert.equal(policy.dailyTokens, 1_000_000_000);
  assert.equal(policy.monthlyTokens, 0);
  await assert.rejects(
    () => f.dispatch({ agentId: f.agentId, body: { monthlyTokens: 1_000_000_001 } }),
    (err: { code?: string; extra?: { code?: string } }) =>
      (err.code ?? err.extra?.code) === 'invalid_args',
  );
});

test('AC-10：角色预算拒绝矩阵（不存在/坏 JSON/无变更/冲突/非法值）、CAS 与已停用备注', async (t) => {
  const f = makeRoleProposalFixture(t);
  for (const [args, pattern] of [
    [{ agentId: 999999, body: { dailyTokens: 1 } }, /角色不存在/],
    [{ agentId: f.badAgentId, body: { dailyTokens: 1 } }, /角色预算配置损坏，无法更新/],
    [{ agentId: f.agentId, body: {} }, /至少提供一项角色预算变更|缺少必填参数/],
    [
      { agentId: f.agentId, body: { dailyTokens: 10, clearDaily: true } },
      /同一周期不能同时设置上限与清除/,
    ],
  ] as Array<[Row, RegExp]>) {
    await assert.rejects(
      () => f.dispatch(args),
      (err: { message?: string }) => pattern.test(String(err.message)),
      JSON.stringify(args),
    );
  }
  for (const args of [
    { agentId: f.agentId, body: { dailyTokens: -1 } },
    { agentId: f.agentId, body: { dailyTokens: 1_000_000_001 } },
    { agentId: f.agentId, body: { dailyTokens: 1.5 } },
    { agentId: f.agentId, body: { dailyTokens: '10' } },
    { agentId: f.agentId, body: { clearDaily: 'yes' } },
  ]) {
    await assert.rejects(
      () => f.dispatch(args),
      (err: { code?: string; extra?: { code?: string } }) =>
        (err.code ?? err.extra?.code) === 'invalid_args',
      JSON.stringify(args),
    );
  }
  // 无变更（设置相同值）
  const first = await f.dispatch({ agentId: f.agentId, body: { dailyTokens: 100 } });
  await f.approve((first.proposal as Row).id as number);
  await assert.rejects(
    () => f.dispatch({ agentId: f.agentId, body: { dailyTokens: 100 } }),
    /与当前配置一致，无需变更/,
  );
});

test('AC-10：角色预算 CAS 冲突、已停用角色配置与 URL 名称清洗', async (t) => {
  const f = makeRoleProposalFixture(t);
  // CAS 冲突：版本变化 → 批准失败 target_changed，不改库
  const second = await f.dispatch({ agentId: f.agentId, body: { dailyTokens: 200 } });
  const before = policyRow(f.db, f.agentId);
  f.db
    .prepare('UPDATE ai_workbench_agents SET revision = revision + 1 WHERE id = ?')
    .run(f.agentId);
  const failed = await f.approve((second.proposal as Row).id as number);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failureKind, 'target_changed');
  assert.equal(policyRow(f.db, f.agentId).budget_policy, before.budget_policy);
  // 已停用角色：允许设置/清除，摘要带备注，四维与未知键保留
  const disabled = await f.dispatch({
    agentId: f.disabledAgentId,
    body: { dailyTokens: 250, clearMonthly: true },
  });
  const disabledRow = getProposal(f.db, (disabled.proposal as Row).id as number) as unknown as Row;
  assert.ok(String(disabledRow.summary).includes('角色已停用，预算在重新启用后生效'));
  assert.equal((await f.approve((disabled.proposal as Row).id as number)).status, 'completed');
  const disabledPolicy = JSON.parse(
    String(policyRow(f.db, f.disabledAgentId).budget_policy),
  ) as unknown as Row;
  assert.equal(disabledPolicy.dailyTokens, 250);
  assert.equal('monthlyTokens' in disabledPolicy, false);
  assert.equal(disabledPolicy.rounds, 4);
  assert.deepEqual(disabledPolicy.extra, { nested: true });
  // URL 名称清洗：标题与审计不含 URL
  const urlCreated = await f.dispatch({ agentId: f.urlAgentId, body: { dailyTokens: 11 } });
  const urlTitle = String((urlCreated.proposal as Row).title);
  assert.equal(urlTitle.includes('https://'), false);
  assert.ok(urlTitle.includes('[链接已脱敏]'));
  const urlAudit = f.audit.filter(
    (entry) => entry.action === 'ai.agent.budget_update' && entry.targetId === f.urlAgentId,
  );
  assert.equal(JSON.stringify(urlAudit).includes('https://'), false);
});

test('AC-10：budget_policy 空串/纯空白按坏 JSON 拒绝，不建提案不覆盖', async (t) => {
  const f = makeRoleProposalFixture(t);
  for (const blank of ['', '   ', ' \t\n ']) {
    f.db
      .prepare('UPDATE ai_workbench_agents SET budget_policy = ? WHERE id = ?')
      .run(blank, f.badAgentId);
    const before = policyRow(f.db, f.badAgentId);
    await assert.rejects(
      () => f.dispatch({ agentId: f.badAgentId, body: { dailyTokens: 1 } }),
      /角色预算配置损坏，无法更新/,
      JSON.stringify(blank),
    );
    assert.deepEqual(policyRow(f.db, f.badAgentId), before);
  }
  const proposals = f.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as {
    n: number;
  };
  assert.equal(Number(proposals.n), 0, '拒绝不产生提案');
});

test('AC-10：角色指纹 CAS（直改两键不改 revision）冲突失败且不覆盖', async (t) => {
  const f = makeRoleProposalFixture(t);
  const created = await f.dispatch({ agentId: f.agentId, body: { dailyTokens: 300 } });
  const proposal = created.proposal as Row;
  const before = policyRow(f.db, f.agentId);
  const directPolicy = {
    rounds: 8,
    toolCalls: 20,
    durationSeconds: 240,
    maxTokens: 150000,
    customFlag: 'keep-me',
    dailyTokens: 12345,
  };
  const directText = JSON.stringify(directPolicy);
  f.db
    .prepare('UPDATE ai_workbench_agents SET budget_policy = ? WHERE id = ?')
    .run(directText, f.agentId);
  assert.equal(policyRow(f.db, f.agentId).revision, before.revision, 'revision 未变');
  const failed = await f.approve(proposal.id as number);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failureKind, 'target_changed');
  const after = policyRow(f.db, f.agentId);
  assert.equal(after.budget_policy, directText, '外部直改值不被覆盖');
  assert.equal(after.revision, before.revision);
  assert.equal(
    f.audit.some((entry) => entry.action === 'ai.agent.budget_update'),
    false,
    '冲突失败零二次写入/审计',
  );
});

function eventSchedulerDeps(
  w: ReturnType<typeof seedTriggerWorld>,
  state: { audit: Row[] },
): Parameters<typeof evaluateEvent>[0] {
  return {
    db: w.db,
    clock: () => w.clock.now,
    launch: (raw: Row) =>
      launchTriggerRun(makeTriggerDeps(w.db, state.audit, w.clock, w.runnerCalls, w.warns), {
        triggerId: raw.triggerId,
        triggerName: raw.triggerName,
        triggerType: raw.triggerType,
        promptTemplate: String(raw.prompt ?? '事件巡检'),
        agentId: raw.agentId,
        deliveryText: String(raw.deliveryText ?? '{}'),
        eventKey: raw.eventKey ?? null,
        eventObjectId: raw.eventObjectId ?? null,
        eventObjectTypeName: String(raw.eventObjectTypeName ?? ''),
        eventFields: raw.eventFields as Row | undefined,
      } as never),
    warn: () => {},
  };
}

async function waitLastFiredCleared(db: PlatformDatabase, triggerId: number): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (lastFiredOf(db, triggerId) === null) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('last_fired_at 未在预期时间内回滚');
}

function lastFiredOf(db: PlatformDatabase, triggerId: number): unknown {
  return (
    db.prepare('SELECT last_fired_at FROM ai_workbench_triggers WHERE id = ?').get(triggerId) as
      { last_fired_at: unknown } | undefined
  )?.last_fired_at;
}

test('AC-09：事件触发器闸门拒绝回滚 last_fired_at，零运行行且限频审计', async (t) => {
  resetTriggerBudgetAuditState();
  resetSchedulerEvalState();
  const w = seedTriggerWorld(t);
  setSetting(w.db, SCHEDULER_ENABLED_SETTING_KEY, '1');
  const eventTrigger = insertTrigger(w.db, {
    name: `${BUDGET_PREFIX}事件预算闸门`,
    type: 'event',
    schedule: null,
    event_key: 'service_down',
    filter: '{}',
    agent_id: w.agentId,
    prompt_template: '事件巡检',
    delivery: '{}',
    dedupe: '{}',
    enabled: 1,
    createdBy: 'test',
    now: NOW,
  });
  const state = { audit: [] as Row[] };
  const deps = eventSchedulerDeps(w, state);
  const item = {
    eventKey: 'service_down',
    objectKey: 'monitor:1',
    objectName: '服务',
    fields: { monitorId: 1 },
    occurredAt: w.clock.now,
  };
  assert.equal(evaluateEvent(deps, item).fired, true, '仲裁先行占位');
  await waitLastFiredCleared(w.db, eventTrigger.id);
  assert.equal(lastFiredOf(w.db, eventTrigger.id), null, '事件闸门拒绝后 last_fired_at 原子回滚');
  assert.equal(countRows(w.db, 'ai_workbench_runs'), 0);
  assert.equal(w.runnerCalls.length, 0);
  assert.equal(state.audit.filter((entry) => entry.action === 'ai.run.budget_exceeded').length, 1);
  assert.equal(
    state.audit.some((entry) => entry.action === 'ai_trigger.fired'),
    false,
  );
  // 回滚后再次事件仍可仲裁触发，但同周期审计限频仍只有 1 条
  assert.equal(evaluateEvent(deps, { ...item, occurredAt: w.clock.now + 60_000 }).fired, true);
  await waitLastFiredCleared(w.db, eventTrigger.id);
  assert.equal(lastFiredOf(w.db, eventTrigger.id), null);
  assert.equal(state.audit.filter((entry) => entry.action === 'ai.run.budget_exceeded').length, 1);
});

test('AC-09 ③：会话连续 12 次发起，第 11/12 次被发送限流拒绝且不追加预算审计', (t) => {
  const h = makeRunHarness(t);
  const agentId = agentIdByName(h.db, '通用助手');
  setAgentBudgetPolicy(h.db, agentId, { dailyTokens: 100 });
  seedRoleUsage(h.db, agentId, 150);
  const results: Row[] = [];
  for (let index = 0; index < 12; index += 1) {
    results.push(
      h.service.sendMessage(
        h.conversationId,
        { content: `连续发起 ${index}`, agent: '通用助手' },
        ACTOR,
      ) as unknown as Row,
    );
  }
  for (let index = 0; index < 10; index += 1)
    assert.equal(results[index].error, 'agent_budget_exceeded', `第 ${index + 1} 次预算拒绝`);
  for (const index of [10, 11]) {
    assert.equal(results[index].error, 'rate_limited');
    assert.equal(results[index].detail, 'conversation_rate_limited');
  }
  assert.equal(
    h.audit.filter((entry) => entry.action === 'ai.run.budget_exceeded').length,
    10,
    '前 10 次恰 1 条预算审计，限流拒绝不追加',
  );
  assert.equal(countRows(h.db, 'ai_workbench_runs'), 0, '拒绝未占名额、未建运行');
});
