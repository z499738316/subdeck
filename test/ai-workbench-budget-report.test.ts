/*
 * AI 费用报表扩展三段测试（Phase 4 批 4）：
 * AC-16 调用质量（与 analyze_ai_usage 共用 quality 纯函数）/ 预算执行（当前周期读数）/
 *       按角色用量（工作台，≤10 行、敏感名称省略）；零模型、只读、128 KiB 拒绝不截断、投递桩；
 * AC-17 既有四段逐字节回归；周报 / 月报创建方式（schema 与文档）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  gatherReportContext,
  localDayKey,
} from '../src/modules/ai-workbench/outputs/report-data.js';
import { renderReportContent } from '../src/modules/ai-workbench/outputs/report-render.js';
import { generateReport } from '../src/modules/ai-workbench/outputs/engine-common.js';
import { evaluateOutputs } from '../src/modules/ai-workbench/outputs/engine.js';
import { resetOutputEngineState } from '../src/modules/ai-workbench/outputs/engine-state.js';
import { resetOutputDeliveryStateForTest } from '../src/modules/ai-workbench/outputs/summary-delivery.js';
import { getOutputRow } from '../src/modules/ai-workbench/outputs/store.js';
import { OUTPUT_AUDIT_ACTIONS } from '../src/modules/ai-workbench/outputs/audit.js';
import { reportWindowOf, formatLocal } from '../src/modules/ai-workbench/outputs/windows.js';
import { readCallQuality } from '../src/modules/ai-workbench/budget/quality.js';
import { readBudgetSnapshot } from '../src/modules/ai-workbench/budget/snapshot.js';
import { BUDGET_ROLE_USAGE_NOTE } from '../src/modules/ai-workbench/budget/copy.js';
import { budgetPeriodRange, beijingDayKey } from '../src/shared/ai/budget-config.js';
import { OUTPUT_WRITE_TOOL_INPUT_SCHEMAS } from '../src/modules/ai-workbench/tools/output-write-schemas.js';
import {
  BUDGET_PREFIX,
  agentIdByName,
  insertAccessKey,
  insertAiAggregate,
  insertAiModelResource,
  seedAiLog,
  seedUsageCounter,
  setAgentBudgetPolicy,
} from './helpers/budget-fixtures.ts';
import type { PlatformDatabase } from '../src/types/db.js';

type Row = Record<string, unknown>;
const NOW = new Date(2026, 11, 30, 12, 0, 0).getTime(); // 周三 12:00（本地 CST）

function makeTempDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b4rep-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db as unknown as PlatformDatabase;
}

function setSetting(db: PlatformDatabase, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

function insertAgent(db: PlatformDatabase, name: string, policy: unknown): number {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_agents
       (name, builtin, system_prompt, budget_policy, enabled, revision, created_at, updated_at)
     VALUES (?, 0, '角色提示词', ?, 1, 1, ?, ?)`,
    )
    .run(name, JSON.stringify(policy), NOW, NOW) as { lastInsertRowid: number | bigint };
  return Number(info.lastInsertRowid);
}

function sectionOrder(content: string): number[] {
  return [
    '## 总费用',
    '## 按模型',
    '## 按渠道',
    '## 按聚合',
    '## 调用质量',
    '## 预算执行',
    '## 按角色用量（工作台）',
  ].map((header) => content.indexOf(header));
}

function assertOrdered(content: string): void {
  const indexes = sectionOrder(content);
  assert.ok(
    indexes.every((index) => index >= 0),
    `缺段：${indexes.join(',')}`,
  );
  assert.deepEqual(
    [...indexes].sort((a, b) => a - b),
    indexes,
    '固定段序且新增三段在按聚合之后',
  );
}

/* ------------------- AC-17/AC-16 空库与旧四段回归 ------------------- */

function legacyPrefixExpected(ctx: ReturnType<typeof gatherReportContext>, title: string): string {
  const lines = [
    `# ${title}`,
    '',
    '- 报表类型：AI 费用报表',
    `- 统计周期：${ctx.window.label}`,
    `- 统计窗口：${formatLocal(ctx.window.startMs)} 至 ${formatLocal(ctx.window.endMs)}（服务器本地时间）`,
    `- 生成时间：${formatLocal(ctx.now)}`,
    '',
    '## 总费用',
    '- 本期无数据',
    '- 费用说明：估算值（定格），非账单',
    '',
    '## 按模型',
    '- 本期无数据',
    '',
    '## 按渠道',
    '- 本期无数据',
    '',
    '## 按聚合',
    '- 本期无数据',
  ];
  return lines.join('\n');
}

test('AC-17/AC-16 空库：旧四段逐字节不变、追加三段、未配置预算/无数据口径', (t) => {
  const db = makeTempDb(t);
  const before = {
    runs: (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }).n,
    proposals: (
      db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as { n: number }
    ).n,
  };
  const ctx = gatherReportContext(db, 'ai_cost', 'week', NOW);
  const content = renderReportContent({ ...ctx, title: '空库费用报表' });
  assertOrdered(content);
  assert.equal(
    content.slice(0, legacyPrefixExpected(ctx, '空库费用报表').length),
    legacyPrefixExpected(ctx, '空库费用报表'),
  );
  assert.equal(content.endsWith('\n'), true);
  assert.equal(content.includes('\r'), false, '仅 LF');
  const qualityIdx = content.indexOf('## 调用质量');
  const qualityBlock = content.slice(qualityIdx, content.indexOf('## 预算执行'));
  assert.ok(qualityBlock.includes('- 本期无数据'));
  assert.ok(qualityBlock.includes('覆盖说明：窗口内无访问日志数据'));
  const budgetBlock = content.slice(
    content.indexOf('## 预算执行'),
    content.indexOf('## 按角色用量（工作台）'),
  );
  assert.ok(
    budgetBlock.includes('- 口径：为生成时刻的当前日 / 月周期读数（北京时间），非本报表窗口'),
  );
  assert.ok(budgetBlock.includes('- 未配置预算'));
  assert.equal(budgetBlock.includes('预算执行已关闭'), false);
  const roleBlock = content.slice(content.indexOf('## 按角色用量（工作台）'));
  assert.ok(roleBlock.includes('- 本期无数据'));
  assert.ok(roleBlock.includes(`- ${BUDGET_ROLE_USAGE_NOTE}`));
  assert.deepEqual(
    {
      runs: (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }).n,
      proposals: (
        db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as { n: number }
      ).n,
    },
    before,
    '渲染零运行、零提案、零模型',
  );
});

/* ------------------- AC-16 主路径 ------------------- */

interface ReportFixture {
  aggregateId: number;
  roleId: number;
  urlRoleId: number;
  window: ReturnType<typeof reportWindowOf>;
}

// prettier-ignore
const REPORT_BUDGET = { enabled: true, dailyTokens: 1000, monthlyTokens: null, dailyCost: null, monthlyCost: null, softPercent: 80, hardAction: 'reject' };

function seedReportAggregate(db: PlatformDatabase, dayKey: string): number {
  const resourceId = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}报表模型`,
    models: [
      { model: 'm1', mappings: ['pub1'], type: 'chat', enabled: true, budget: REPORT_BUDGET },
    ],
  });
  const budget = REPORT_BUDGET;
  const aggregateId = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}报表聚合`,
    config: {
      mode: 'regular',
      targets: [
        { resourceId, model: 'm1', type: 'chat', mapping: 'pub1', priority: 10, weight: 10 },
      ],
      budget,
    },
  });
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: aggregateId,
    periodType: 'day',
    periodKey: dayKey,
    requests: 3,
    tokensIn: 900,
  });
  const keyBudget = (daily: number): string =>
    JSON.stringify({ ...REPORT_BUDGET, dailyTokens: daily });
  const k1 = insertAccessKey(db, aggregateId, { budgetJson: keyBudget(100) });
  insertAccessKey(db, aggregateId, { budgetJson: keyBudget(5000) });
  seedUsageCounter(db, {
    scopeType: 'key',
    scopeId: k1,
    periodType: 'day',
    periodKey: dayKey,
    tokensIn: 150,
  });
  return aggregateId;
}

function seedReportRoles(
  db: PlatformDatabase,
  dayKey: string,
): { roleId: number; urlRoleId: number } {
  const roleId = agentIdByName(db, '通用助手');
  setAgentBudgetPolicy(db, roleId, { rounds: 8, dailyTokens: 500000, monthlyTokens: null });
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: roleId,
    periodType: 'day',
    periodKey: dayKey,
    tokensIn: 200000,
  });
  const urlRoleId = insertAgent(db, 'https://leak.example.test/role', { dailyTokens: 1000 });
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: urlRoleId,
    periodType: 'day',
    periodKey: dayKey,
    tokensIn: 1500,
  });
  return { roleId, urlRoleId };
}

function seedReportBudgets(db: PlatformDatabase): {
  aggregateId: number;
  roleId: number;
  urlRoleId: number;
} {
  const dayKey = budgetPeriodRange('day', NOW).key;
  const aggregateId = seedReportAggregate(db, dayKey);
  const roles = seedReportRoles(db, dayKey);
  setSetting(db, 'ai_budget_enforcement', '1');
  return { aggregateId, ...roles };
}

function seedReportWindowData(
  db: PlatformDatabase,
  window: ReturnType<typeof reportWindowOf>,
): void {
  const inWindow = new Date(window.startMs + 3_600_000).toISOString();
  seedAiLog(db, {
    createdAt: inWindow,
    status: 200,
    durationMs: 1000,
    detail: { upstream_attempts: 1 },
  });
  seedAiLog(db, {
    createdAt: inWindow,
    status: 200,
    durationMs: 2000,
    detail: { upstream_attempts: 2 },
  });
  seedAiLog(db, {
    createdAt: inWindow,
    status: 502,
    durationMs: 3000,
    detail: {
      upstream_attempts: 2,
      usage_estimated: true,
      error: { type: 'upstream_error', code: 502, status_code: 502 },
    },
  });
  const startKey = beijingDayKey(window.startMs);
  const dayKey = startKey;
  for (let index = 0; index < 12; index += 1) {
    const agentId = insertAgent(db, `${BUDGET_PREFIX}角色-${String(index).padStart(2, '0')}`, {
      rounds: 2,
    });
    seedUsageCounter(db, {
      scopeType: 'workbench',
      scopeId: agentId,
      periodType: 'day',
      periodKey: dayKey,
      requests: 12 - index,
      tokensIn: 100 + index,
      tokensOut: 10,
    });
  }
}

function buildReportFixture(t: { after(fn: () => unknown): unknown }): {
  db: PlatformDatabase;
  fixture: ReportFixture;
} {
  const db = makeTempDb(t);
  const fixture = seedReportBudgets(db);
  const window = reportWindowOf('week', NOW);
  seedReportWindowData(db, window);
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: fixture.urlRoleId,
    periodType: 'day',
    periodKey: beijingDayKey(window.startMs),
    requests: 100,
    tokensIn: 1500,
    tokensOut: 0,
  });
  return { db, fixture: { ...fixture, window } };
}

function assertBudgetSection(content: string, db: PlatformDatabase): void {
  const block = content.slice(
    content.indexOf('## 预算执行'),
    content.indexOf('## 按角色用量（工作台）'),
  );
  assert.ok(block.includes('- 口径：为生成时刻的当前日 / 月周期读数（北京时间），非本报表窗口'));
  assert.ok(block.includes('- 聚合预算：已配置 1 个，超限 0 个，预警 1 个'));
  assert.ok(block.includes('- 访问密钥限额：已配置 2 个，超限 1 个，预警 0 个'));
  assert.ok(block.includes('- 模型预算：已配置 1 个（只保存不执行）'));
  assert.ok(block.includes('- 工作台角色预算：已配置 2 个，超限 1 个，预警 0 个'));
  assert.equal(block.includes('预算执行已关闭'), false);
  const snapshot = readBudgetSnapshot(db, NOW);
  assert.equal(snapshot.enforcement, true);
}

test('AC-16：调用质量与 analyze 同源、预算执行当前周期、角色用量 ≤10 行与敏感名称省略', (t) => {
  const { db, fixture } = buildReportFixture(t);
  const ctx = gatherReportContext(db, 'ai_cost', 'week', NOW);
  const content = renderReportContent({ ...ctx, title: 'AI 费用周报' });
  assertOrdered(content);
  const data = (
    ctx.payload as unknown as {
      kind: 'ai_cost';
      data: { extras: { quality: Row; budget: Row; roleUsage: Row[] } };
    }
  ).data;
  const direct = readCallQuality(db, ctx.coverage.effectiveStartMs, ctx.window.endMs, NOW);
  assert.deepEqual(data.extras.quality, direct, '报表与 analyze 共用 quality 纯函数同参数同结果');
  assert.equal(direct.qualitySource, 'logs');
  assert.equal(direct.errorRate, 33.33);
  assert.equal(direct.successRate, 66.67);
  assert.equal(direct.retryShare, 66.67);
  assert.equal(direct.estimatedShare, 33.33);
  assert.equal(direct.latencyAvgMs, 2000);
  const qualityBlock = content.slice(
    content.indexOf('## 调用质量'),
    content.indexOf('## 预算执行'),
  );
  assert.ok(qualityBlock.includes('- 成功率：66.67%（请求 3，失败 1）'));
  assert.ok(qualityBlock.includes('- 错误率：33.33%；平均延迟 2000 毫秒，P95 延迟 3000 毫秒'));
  assert.ok(qualityBlock.includes('- 重试 / 切换占比：66.67%；估算占比：33.33%'));
  assert.ok(qualityBlock.includes('错误类别 Top 5：'));
  assertBudgetSection(content, db);
  // 角色用量：窗口内 12+2 个角色按请求数降序 Top 10；URL 名称省略
  const rows = data.extras.roleUsage;
  assert.equal(rows.length, 10);
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(Number(rows[i - 1].requests) >= Number(rows[i].requests));
  }
  const roleBlock = content.slice(content.indexOf('## 按角色用量（工作台）'));
  assert.equal(roleBlock.includes('https://'), false, 'URL 名称整值省略');
  assert.ok(roleBlock.includes('（已省略）'));
  assert.equal(roleBlock.includes(BUDGET_PREFIX + '角色-'), true);
  assert.equal(
    roleBlock.split('\n').filter((line) => line.startsWith('- ') && line.includes('请求 ')).length,
    10,
    '明细 ≤10 行',
  );
  assert.ok(roleBlock.includes(`- ${BUDGET_ROLE_USAGE_NOTE}`));
  void fixture;
});

test('AC-16：执行开关关闭显示「预算执行已关闭」、角色预算不受开关影响', (t) => {
  const { db } = buildReportFixture(t);
  setSetting(db, 'ai_budget_enforcement', '0');
  const ctx = gatherReportContext(db, 'ai_cost', 'week', NOW);
  const content = renderReportContent({ ...ctx, title: '关闭执行周报' });
  const budgetBlock = content.slice(
    content.indexOf('## 预算执行'),
    content.indexOf('## 按角色用量（工作台）'),
  );
  assert.ok(budgetBlock.includes('- 预算执行已关闭'));
  assert.ok(
    budgetBlock.includes('- 工作台角色预算：已配置 2 个，超限 1 个，预警 0 个'),
    '角色预算不受全局执行开关影响',
  );
});

function insertReportOutput(db: PlatformDatabase): number {
  const definition = JSON.stringify({ reportKind: 'ai_cost', period: 'week' });
  const inserted = db
    .prepare(
      `INSERT INTO ai_workbench_outputs
       (type, title, definition, schedule, delivery, enabled, content, last_generated_at, created_by, created_at, updated_at)
     VALUES ('report', ?, ?, '0 9 * * 1', '{"channelIds":[1],"deepLink":true}', 1, '旧正文', 123, 'test', 0, 0)`,
    )
    .run(`${BUDGET_PREFIX}费用周报`, definition) as { lastInsertRowid: number | bigint };
  return Number(inserted.lastInsertRowid);
}

function reportDepsOf(
  db: PlatformDatabase,
  audit: Row[],
  plans: string[],
): Parameters<typeof generateReport>[0] {
  return {
    db,
    clock: () => NOW,
    warn: () => {},
    audit: { write: (entry: Row) => void audit.push(entry) },
    deliverToChannel: async (input: { body: string }) => {
      plans.push(input.body);
      return { ok: true, retryable: false, errorKind: '' };
    },
  };
}

async function assertReportTooLargeRejected(
  db: PlatformDatabase,
  outputId: number,
  deps: Parameters<typeof generateReport>[0],
  audit: Row[],
  plans: string[],
): Promise<void> {
  const old = getOutputRow(db, outputId) as unknown as Row;
  const failedPlan = await generateReport(
    { ...deps, hooks: { overrideContent: () => 'x'.repeat(128 * 1024 + 1) } },
    old as never,
    NOW + 1000,
  );
  assert.equal(failedPlan, null);
  const after = getOutputRow(db, outputId) as unknown as Row;
  assert.equal(after.content, old.content, '超限不覆盖、不截断');
  assert.equal(after.last_generated_at, NOW, '超限不更新时间');
  assert.equal(
    audit.filter((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.generateFailed).length,
    1,
  );
  assert.equal(String((audit.at(-1)?.detail as Row).failureKind), 'content_too_large');
  assert.equal(plans.length, 0, 'generateReport 本身不投递；由引擎投递链接口');
}

test('AC-16：generateReport 写入三段、零模型零运行；128 KiB 超限拒绝不截断', async (t) => {
  const { db } = buildReportFixture(t);
  const outputId = insertReportOutput(db);
  const audit: Row[] = [];
  const plans: string[] = [];
  const deps = reportDepsOf(db, audit, plans);
  const row = getOutputRow(db, outputId) as unknown as Row;
  const plan = await generateReport(deps as never, row as never, NOW);
  assert.ok(plan, '生成成功返回投递计划');
  assert.equal(plan?.type, 'report');
  const saved = getOutputRow(db, outputId) as unknown as Row;
  assert.equal(saved.last_generated_at, NOW);
  const savedContent = String(saved.content);
  assert.ok(savedContent.includes('## 调用质量'));
  assert.ok(savedContent.includes('## 预算执行'));
  assert.ok(savedContent.includes('## 按角色用量（工作台）'));
  assert.equal(Buffer.byteLength(savedContent, 'utf8') <= 128 * 1024, true);
  assert.equal(audit.filter((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.generated).length, 1);
  assert.equal(
    audit.some((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.generateFailed),
    false,
  );
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }).n,
    0,
    '零运行/零模型',
  );
  assert.ok((plan?.keyLines.length ?? 0) > 0);
  await assertReportTooLargeRejected(db, outputId, deps, audit, plans);
});

/* ------------------- AC-17 既有四段有数据回归 ------------------- */

function seedLegacyCostData(db: PlatformDatabase, window: ReturnType<typeof reportWindowOf>): void {
  const inWindow = new Date(window.startMs + 2 * 3_600_000).toISOString();
  seedAiLog(db, {
    createdAt: inWindow,
    status: 200,
    durationMs: 500,
    model: 'm1',
    detail: { usage: { total_tokens: 100 } },
    targetId: 7,
  });
  seedAiLog(db, {
    createdAt: inWindow,
    status: 502,
    durationMs: 600,
    model: 'm2',
    detail: { usage: { total_tokens: 50 }, estimated: true },
    targetId: 7,
  });
}

test('AC-17：既有四段（总费用/按模型/按渠道/按聚合）在追加三段后内容与顺序不变', (t) => {
  const db = makeTempDb(t);
  const window = reportWindowOf('week', NOW);
  seedLegacyCostData(db, window);
  const ctx = gatherReportContext(db, 'ai_cost', 'week', NOW);
  const content = renderReportContent({ ...ctx, title: '旧四段回归' });
  assertOrdered(content);
  const prefix = content.slice(0, content.indexOf('\n\n## 调用质量'));
  assert.ok(prefix.includes('## 总费用'));
  assert.ok(prefix.includes('- 请求数：2'));
  assert.ok(prefix.includes('## 按模型'));
  assert.ok(prefix.includes('## 按渠道'));
  assert.ok(prefix.includes('## 按聚合'));
  assert.equal(prefix.includes('## 调用质量'), false);
  // 既有数据与渲染重复两次逐字节一致（确定性）
  const again = renderReportContent({
    ...gatherReportContext(db, 'ai_cost', 'week', NOW),
    title: '旧四段回归',
  });
  assert.equal(again, content);
  // 日/月周期也追加同样三段且窗口标签正确
  for (const period of ['day', 'month'] as const) {
    const pctx = gatherReportContext(db, 'ai_cost', period, NOW);
    const pcontent = renderReportContent({ ...pctx, title: `周期-${period}` });
    assertOrdered(pcontent);
    assert.ok(pcontent.includes(`- 统计周期：${pctx.window.label}`));
  }
});

/* ------------------- AC-17 周报 / 月报创建方式 ------------------- */

test('AC-17：create_output 报表定义支持 ai_cost × day/week/month（周报/月报创建方式）', () => {
  const schema = OUTPUT_WRITE_TOOL_INPUT_SCHEMAS.create_output as {
    properties: {
      body: { properties: { definition: Record<string, unknown>; type: { enum: string[] } } };
    };
  };
  assert.ok(schema.properties.body.properties.type.enum.includes('report'));
  const definitionSchema = schema.properties.body.properties.definition as {
    properties?: { reportKind?: { enum?: string[] }; period?: { enum?: string[] } };
  };
  const defs = JSON.stringify(definitionSchema);
  assert.ok(defs.includes('ai_cost'));
  assert.ok(defs.includes('week'));
  assert.ok(defs.includes('month'));
  void localDayKey;
});

function seedWeeklyReport(t: Parameters<typeof buildReportFixture>[0]): {
  db: PlatformDatabase;
  outputId: number;
} {
  const { db } = buildReportFixture(t);
  setSetting(db, 'ai_trigger_scheduler_enabled', '1');
  const ts = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO notification_channels (id, name, type, enabled, config_encrypted, created_at, updated_at)
     VALUES (1, '投递桩渠道', 'webhook', 1, '', ?, ?)`,
  ).run(ts, ts);
  const inserted = db
    .prepare(
      `INSERT INTO ai_workbench_outputs
       (type, title, definition, schedule, delivery, enabled, content, last_generated_at, created_by, created_at, updated_at)
       VALUES ('report', ?, ?, '* * * * *', '{"channelIds":[1],"deepLink":false}', 1, NULL, NULL, 'test', 0, 0)`,
    )
    .run(
      `${BUDGET_PREFIX}AI 费用周报`,
      JSON.stringify({ reportKind: 'ai_cost', period: 'week' }),
    ) as { lastInsertRowid: number | bigint };
  return { db, outputId: Number(inserted.lastInsertRowid) };
}

test('AC-16 周报引擎端到端：到点生成并投递摘要桩，保存正文含新增三段，零模型', async (t) => {
  resetOutputEngineState();
  resetOutputDeliveryStateForTest();
  const { db, outputId } = seedWeeklyReport(t);
  let now = new Date(2026, 11, 30, 12, 0, 30).getTime();
  const audit: Row[] = [];
  const deliveries: Array<{ channelId: number; title: string; body: string }> = [];
  const deps = {
    db,
    clock: () => now,
    warn: () => undefined,
    audit: { write: (entry: Row) => void audit.push(entry) },
    deliverToChannel: (input: { channelId: number; title: string; body: string }) => {
      deliveries.push({ channelId: input.channelId, title: input.title, body: input.body });
      return { ok: true, retryable: false, errorKind: '' };
    },
  };
  await evaluateOutputs(deps as never);
  now += 70_000;
  const result = await evaluateOutputs(deps as never);
  assert.equal(result.generated, 1);
  assert.equal(result.failed, 0);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].channelId, 1);
  assert.ok(deliveries[0].body.length <= 1000, '摘要正文 ≤1000');
  assert.ok(deliveries[0].body.includes('AI 费用周报'), '投递摘要含报表标题');
  const saved = db
    .prepare('SELECT content FROM ai_workbench_outputs WHERE id = ?')
    .get(outputId) as Row;
  const content = String(saved.content);
  for (const header of [
    '## 总费用',
    '## 按模型',
    '## 按渠道',
    '## 按聚合',
    '## 调用质量',
    '## 预算执行',
    '## 按角色用量（工作台）',
  ])
    assert.ok(content.includes(header), `正文缺段 ${header}`);
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }).n,
    0,
    '报表生成零运行/零模型',
  );
  assert.ok(
    audit.some((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.delivered),
    '投递审计',
  );
});
