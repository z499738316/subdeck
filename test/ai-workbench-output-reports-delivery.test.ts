/*
 * 报表生成与摘要投递用例（Phase 3 批次 2）：
 * - AC-04 五类 × 三周期确定性模板、零模型、空库缺数据、保留期覆盖、数字核对、敏感名称省略；
 * - AC-05 深链 / lark_md 转义 / 投递前脱敏 / 摘要 ≤1000 / 重试 3 次 / 不可重试 1 次 /
 *   失败关闭（channel_missing）/ 队列满 queue_full / 停用 output_disabled / 每渠道审计；
 * - 生成失败保留上次正文、不投递、写 generate_failed。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PlatformDatabase } from '../src/types/db.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { gatherReportContext } from '../src/modules/ai-workbench/outputs/report-data.js';
import { renderReportContent } from '../src/modules/ai-workbench/outputs/report-render.js';
import {
  buildOutputDeepLink,
  buildOutputSummaryBody,
  deliverOutputSummary,
  outputDeliveryTitle,
  resetOutputDeliveryStateForTest,
  setOutputInFlightForTest,
} from '../src/modules/ai-workbench/outputs/summary-delivery.js';
import { evaluateOutputs } from '../src/modules/ai-workbench/outputs/engine.js';
import { resetOutputEngineState } from '../src/modules/ai-workbench/outputs/engine-state.js';
import { OUTPUT_AUDIT_ACTIONS } from '../src/modules/ai-workbench/outputs/audit.js';
import { reportWindowOf } from '../src/modules/ai-workbench/outputs/windows.js';
import { getOutputRow } from '../src/modules/ai-workbench/outputs/store.js';
import type {
  OutputReportKind,
  OutputReportPeriod,
} from '../src/modules/ai-workbench/outputs/report-types.js';

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiout-rep-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function addAccessLog(
  db: PlatformDatabase,
  input: {
    createdAt: string;
    kind?: string;
    status?: number;
    bytes?: number;
    targetName?: string;
    path?: string;
    method?: string;
    model?: string;
    detail?: unknown;
  },
): void {
  db.prepare(
    `INSERT INTO access_logs (created_at, kind, target_type, target_name, method, path, status,
       bytes, model, detail)
     VALUES (?, ?, 'aggregate', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.createdAt,
    input.kind ?? 'sub',
    input.targetName ?? '主聚合',
    input.method ?? 'GET',
    input.path ?? '/sub/test',
    input.status ?? 200,
    input.bytes ?? 0,
    input.model ?? '',
    JSON.stringify(input.detail ?? {}),
  );
}

const KINDS: OutputReportKind[] = ['traffic', 'subscription_status', 'ai_cost', 'health', 'host'];
const PERIODS: OutputReportPeriod[] = ['day', 'week', 'month'];

test('AC-04 五类 × 三周期空库：固定段落顺序、本期无数据、费用说明、历史指标说明、仅 LF、零模型', (t) => {
  const db = makeDb(t);
  const now = new Date(2026, 11, 29, 10, 30, 0).getTime();
  for (const kind of KINDS) {
    for (const period of PERIODS) {
      const ctx = gatherReportContext(db, kind, period, now);
      const content = renderReportContent({ ...ctx, title: '空库报表' });
      assert.ok(content.endsWith('\n'));
      assert.equal(content.includes('\r'), false, '仅 LF 换行');
      assert.ok(content.includes(`- 统计周期：${ctx.window.label}`));
      assert.ok(content.includes('- 本期无数据'), `${kind}/${period} 缺数据标注`);
      assert.equal(content.includes('环比：'), false, '无数据不出现环比');
      if (kind === 'traffic') {
        const idx = ['## 总量', '## 按类型', '## Top 目标', '## 趋势', '## AI 请求小计'].map((h) =>
          content.indexOf(h),
        );
        assert.deepEqual(
          [...idx].sort((a, b) => a - b),
          idx,
          '固定段落顺序',
        );
        assert.ok(idx.every((i) => i >= 0));
      }
      if (kind === 'ai_cost') assert.ok(content.includes('费用说明：估算值（定格），非账单'));
      if (kind === 'host') {
        assert.ok(content.includes('历史指标需启用 VictoriaMetrics，本期未提供'));
      }
    }
  }
  const runs = (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }).n;
  assert.equal(runs, 0, '模板渲染零运行、零模型');
});

function assertTrafficNumbers(db: PlatformDatabase, now: number): void {
  const day = reportWindowOf('day', now);
  const inside = new Date(day.startMs + 3_600_000).toISOString();
  const prev = new Date(day.previousStartMs + 3_600_000).toISOString();
  addAccessLog(db, { createdAt: inside, bytes: 100, status: 200, targetName: '目标甲' });
  addAccessLog(db, { createdAt: inside, bytes: 50, status: 502, targetName: '目标乙' });
  addAccessLog(db, { createdAt: prev, bytes: 10, status: 200, targetName: '目标甲' });
  addAccessLog(db, {
    createdAt: inside,
    kind: 'ai',
    method: 'POST',
    path: '/v1/chat/completions',
    status: 200,
    bytes: 5,
    model: 'gpt-test',
    targetName: '聚合甲',
    detail: { cost: 0.5 },
  });
  const traffic = renderReportContent({
    ...gatherReportContext(db, 'traffic', 'day', now),
    title: '流量日报',
  });
  assert.ok(traffic.includes('- 请求数：3'));
  assert.ok(traffic.includes('- 流量字节：155'));
  assert.ok(traffic.includes('- 错误数：1'));
  assert.ok(traffic.includes('- 错误率：33.33%'));
  assert.ok(traffic.includes('- 环比：上期请求数 1，变化 +2（200.00%）'));
  assert.ok(traffic.includes('## 趋势'));
  const aiCost = renderReportContent({
    ...gatherReportContext(db, 'ai_cost', 'day', now),
    title: '费用日报',
  });
  assert.ok(aiCost.includes('费用估算：0.5（估算值（定格），非账单）'));
  assert.ok(aiCost.includes('- 请求数：1'));
  assert.ok(aiCost.includes('gpt-test'));
  assert.ok(aiCost.includes('聚合甲'));
}

function assertSafeNameAndRetention(db: PlatformDatabase, now: number): void {
  const day = reportWindowOf('day', now);
  const inside = new Date(day.startMs + 3_600_000).toISOString();
  addAccessLog(db, {
    createdAt: inside,
    bytes: 0,
    status: 200,
    targetName: '坏名\tBearer sk-secret-123',
  });
  const safe = renderReportContent({
    ...gatherReportContext(db, 'traffic', 'day', now),
    title: '安全名称',
  });
  assert.equal(safe.includes('sk-secret-123'), false);
  assert.ok(safe.includes('（已省略）'));
  assert.ok(safe.includes('\t') === false || safe.includes('坏名'), '控制字符剥除后保留普通文本');
  db.prepare("INSERT INTO settings (key, value) VALUES ('log_retention_days', '1')").run();
  const partial = renderReportContent({
    ...gatherReportContext(db, 'traffic', 'day', now),
    title: '部分覆盖',
  });
  assert.ok(partial.includes('- 覆盖说明：数据仅覆盖 '));
  const oldNow = new Date(2026, 11, 10, 0, 30, 0).getTime();
  const old = renderReportContent({
    ...gatherReportContext(db, 'traffic', 'month', oldNow),
    title: '过期窗口',
  });
  assert.ok(old.includes('本期无数据（数据保留期为最近 1 天）'));
  assert.equal(old.includes('- 请求数：'), false);
  assert.equal(old.includes('环比：'), false);
}

test('AC-04 数字核对与缺数据：流量/AI 费用逐项相等、对象名称脱敏省略、保留期不足、全窗过期', (t) => {
  const db = makeDb(t);
  const now = new Date(2026, 11, 29, 10, 30, 0).getTime();
  assertTrafficNumbers(db, now);
  assertSafeNameAndRetention(db, now);
});

function seedChannel(db: PlatformDatabase, id = 1): void {
  const ts = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO notification_channels (id, name, type, enabled, config_encrypted, created_at, updated_at)
     VALUES (?, ?, 'webhook', 1, '', ?, ?)`,
  ).run(id, `渠道${id}`, ts, ts);
}

function addOutput(
  db: PlatformDatabase,
  input: {
    type: string;
    title: string;
    definition: unknown;
    schedule?: string;
    delivery?: unknown;
    content?: string;
    last?: number;
  },
): number {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_outputs
         (type, title, definition, schedule, delivery, enabled, content, last_generated_at,
          created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, 'proposal', 1, 1)`,
    )
    .run(
      input.type,
      input.title,
      JSON.stringify(input.definition),
      input.schedule ?? null,
      JSON.stringify(input.delivery ?? {}),
      input.content ?? null,
      input.last ?? null,
    );
  return Number(info.lastInsertRowid);
}

test('AC-04 行级预检非法定义：跳过保留旧正文、不生成/不投递、每次启动 1 条审计、reset 后再 1 条', async (t) => {
  resetOutputEngineState();
  resetOutputDeliveryStateForTest();
  const db = makeDb(t);
  seedChannel(db);
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('ai_trigger_scheduler_enabled', '1')",
  ).run();
  const id = addOutput(db, {
    type: 'report',
    title: '坏定义报表',
    definition: { reportKind: 'bogus', period: 'day' },
    schedule: '* * * * *',
    delivery: { channelIds: [1] },
    content: '上一次正文',
    last: 123,
  });
  let now = new Date(2026, 11, 29, 11, 0, 30).getTime();
  const audit: Array<Record<string, unknown>> = [];
  const deliveries: number[] = [];
  const deps = {
    db,
    clock: () => now,
    warn: () => undefined,
    audit: { write: (e: Record<string, unknown>) => audit.push(e) },
    deliverToChannel: (input: { channelId: number }) => {
      deliveries.push(input.channelId);
      return { ok: true, retryable: false, errorKind: '' };
    },
  };
  await evaluateOutputs(deps);
  now = new Date(2026, 11, 29, 11, 1, 5).getTime();
  const first = await evaluateOutputs(deps);
  assert.equal(first.skipped, 1);
  assert.equal(first.failed, 0);
  assert.equal(first.generated, 0);
  assert.equal(getOutputRow(db, id)?.content, '上一次正文', '保留旧正文');
  assert.equal(getOutputRow(db, id)?.last_generated_at, 123, '不更新时间');
  assert.equal(deliveries.length, 0, '不投递');
  const failed = () => audit.filter((e) => e.action === OUTPUT_AUDIT_ACTIONS.generateFailed);
  assert.equal(failed().length, 1);
  assert.equal((failed()[0].detail as Record<string, unknown>).failureKind, 'invalid_definition');
  now = new Date(2026, 11, 29, 11, 2, 5).getTime();
  assert.equal((await evaluateOutputs(deps)).skipped, 1);
  assert.equal(failed().length, 1, '同一次启动不新增审计');
  resetOutputEngineState();
  now = new Date(2026, 11, 29, 11, 3, 5).getTime();
  assert.equal((await evaluateOutputs(deps)).skipped, 1);
  assert.equal(failed().length, 2, 'reset（模拟重启）后再 1 条');
  assert.equal(
    audit.some(
      (e) =>
        e.action === OUTPUT_AUDIT_ACTIONS.generated &&
        (e.detail as Record<string, unknown>).outputId === id,
    ),
    false,
    '非法行不写 generated 审计',
  );
});

test('AC-05 深链、lark_md 转义、脱敏替换与 ≤1000 预算', (t) => {
  const db = makeDb(t);
  const id = addOutput(db, {
    type: 'report',
    title: '标题',
    definition: { reportKind: 'traffic', period: 'day' },
  });
  assert.equal(buildOutputDeepLink(db, id, false), '', 'deepLink 关不附');
  assert.ok(buildOutputDeepLink(db, id, true).includes('站点基址未配置'), '基址未配置给文字指引');
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('public_base_url', 'https://sub.example.com/')",
  ).run();
  assert.equal(
    buildOutputDeepLink(db, id, true),
    `\n[查看完整报告](https://sub.example.com/#/ai?output=${id})`,
  );
  const sensitive = buildOutputSummaryBody({
    db,
    outputId: id,
    heading: '标题 *星号*',
    keyLines: ['请求数：1', 'Bearer sk-secret-xyz', '见 https://evil.example/x'],
    anomalyLines: ['错误 1 次'],
    deepLink: true,
  });
  assert.equal(sensitive.body.includes('sk-secret-xyz'), false, '含敏感残留段落替换固定文案');
  assert.equal(sensitive.body.includes('evil.example'), false, '含 URL 段落替换固定文案');
  assert.ok(sensitive.body.includes('\\*星号\\*'), 'lark_md 元字符转义');
  assert.ok(sensitive.body.includes(`/#/ai?output=${id}`));
  assert.ok(sensitive.body.length <= 1000);
  assert.ok(outputDeliveryTitle('a'.repeat(300)).length <= 200);
  const long = buildOutputSummaryBody({
    db,
    outputId: id,
    heading: '长'.repeat(2000),
    keyLines: Array.from({ length: 6 }, () => '数'.repeat(300)),
    anomalyLines: ['异'.repeat(300), '常'.repeat(300), '项'.repeat(300)],
    deepLink: true,
  });
  assert.ok(long.body.length <= 1000, '摘要硬上限 1000');
  assert.ok(long.body.endsWith(`/#/ai?output=${id})`), '深链完整保留');
});

interface DeliveryFixture {
  deps: {
    db: PlatformDatabase;
    clock: () => number;
    warn: () => undefined;
    audit: { write: (e: Record<string, unknown>) => void };
    deliverToChannel: (input: { channelId: number; dedupeKey: string }) => {
      ok: boolean;
      retryable: boolean;
      errorKind: string;
    };
  };
  input: {
    outputId: number;
    title: string;
    type: 'report';
    deliveryTitle: string;
    body: string;
    channelIds: number[];
    dedupeKeyBase: string;
  };
  audit: Array<Record<string, unknown>>;
  calls: Array<{ channelId: number; key: string }>;
  id: number;
}

function setupDelivery(t: { after(fn: () => unknown): unknown }): DeliveryFixture {
  resetOutputDeliveryStateForTest();
  const db = makeDb(t);
  const id = addOutput(db, {
    type: 'report',
    title: '投递报表',
    definition: { reportKind: 'traffic', period: 'day' },
  });
  const audit: Array<Record<string, unknown>> = [];
  const calls: Array<{ channelId: number; key: string }> = [];
  const script: Record<number, Array<{ ok: boolean; retryable: boolean; errorKind: string }>> = {
    1: [
      { ok: false, retryable: true, errorKind: 'timeout' },
      { ok: false, retryable: true, errorKind: 'timeout' },
      { ok: true, retryable: false, errorKind: '' },
    ],
    2: [{ ok: false, retryable: false, errorKind: 'http_4xx' }],
    3: [
      { ok: false, retryable: true, errorKind: 'http_5xx' },
      { ok: false, retryable: true, errorKind: 'http_5xx' },
      { ok: false, retryable: true, errorKind: 'http_5xx' },
    ],
    4: [{ ok: false, retryable: false, errorKind: 'channel_missing' }],
  };
  const deps = {
    db,
    clock: () => 1000,
    warn: () => undefined,
    audit: { write: (e: Record<string, unknown>) => audit.push(e) },
    deliverToChannel: (input: { channelId: number; dedupeKey: string }) => {
      calls.push({ channelId: input.channelId, key: input.dedupeKey });
      return script[input.channelId].shift() as {
        ok: boolean;
        retryable: boolean;
        errorKind: string;
      };
    },
  };
  const input = {
    outputId: id,
    title: '投递报表',
    type: 'report' as const,
    deliveryTitle: '投递报表 · 日报（昨日）',
    body: '正文',
    channelIds: [1, 2, 3, 4],
    dedupeKeyBase: 'output:1:1000',
  };
  return { deps, input, audit, calls, id };
}

test('AC-05 投递重试/失败关闭/每渠道审计', async (t) => {
  const fx = setupDelivery(t);
  const result = await deliverOutputSummary(fx.deps, fx.input);
  assert.deepEqual(result, { delivered: 1, failed: 3, skipped: 0 });
  assert.deepEqual(
    fx.calls.map((c) => c.channelId),
    [1, 1, 1, 2, 3, 3, 3, 4],
  );
  const delivered = fx.audit.filter((e) => e.action === OUTPUT_AUDIT_ACTIONS.delivered);
  assert.equal(delivered.length, 1);
  assert.deepEqual(delivered[0].detail, {
    outputId: fx.id,
    title: '投递报表',
    type: 'report',
    channelId: 1,
    attempts: 3,
  });
  const failed = fx.audit.filter((e) => e.action === OUTPUT_AUDIT_ACTIONS.deliverFailed);
  assert.equal(failed.length, 3, '失败渠道各恰 1 条');
  const byChannel = new Map(
    failed.map((e) => [
      (e.detail as Record<string, unknown>).channelId,
      e.detail as Record<string, unknown>,
    ]),
  );
  assert.equal(byChannel.get(2)?.attempts, 1);
  assert.equal(byChannel.get(2)?.errorKind, 'http_4xx');
  assert.equal(byChannel.get(3)?.attempts, 3);
  assert.equal(byChannel.get(4)?.errorKind, 'channel_missing');
  assert.equal(byChannel.get(4)?.attempts, 1);
});

test('AC-05 无渠道不审计 / 队列满 queue_full / 停用 output_disabled', async (t) => {
  const fx = setupDelivery(t);
  const before = fx.audit.length;
  const empty = await deliverOutputSummary(fx.deps, { ...fx.input, channelIds: [] });
  assert.deepEqual(empty, { delivered: 0, failed: 0, skipped: 0 });
  assert.equal(fx.audit.length, before, '无渠道不产生审计');
  setOutputInFlightForTest(20);
  const callCount = fx.calls.length;
  const full = await deliverOutputSummary(fx.deps, { ...fx.input, channelIds: [1, 2] });
  assert.deepEqual(full, { delivered: 0, failed: 0, skipped: 2 });
  assert.equal(fx.calls.length, callCount, '队列满不调用投递');
  assert.ok(
    fx.audit
      .slice(-2)
      .every(
        (e) =>
          e.action === OUTPUT_AUDIT_ACTIONS.deliverFailed &&
          (e.detail as Record<string, unknown>).errorKind === 'queue_full' &&
          (e.detail as Record<string, unknown>).attempts === 0,
      ),
  );
  setOutputInFlightForTest(0);
  const disabledAuditStart = fx.audit.length;
  const disabled = await deliverOutputSummary(
    { ...fx.deps, canDeliver: () => false },
    { ...fx.input, channelIds: [1] },
  );
  assert.deepEqual(disabled, { delivered: 0, failed: 1, skipped: 0 });
  assert.equal(fx.audit.length, disabledAuditStart + 1);
  assert.equal((fx.audit.at(-1)?.detail as Record<string, unknown>).errorKind, 'output_disabled');
});

interface ContentFailureWorld {
  db: PlatformDatabase;
  id: number;
  audit: Array<Record<string, unknown>>;
  deliveries: number[];
  state: { now: number; mode: string };
  deps: {
    db: PlatformDatabase;
    clock: () => number;
    warn: () => undefined;
    audit: { write: (e: Record<string, unknown>) => void };
    deliverToChannel: (input: { channelId: number }) => {
      ok: boolean;
      retryable: boolean;
      errorKind: string;
    };
    hooks: { overrideContent: () => string };
  };
}

function setupContentFailure(t: { after(fn: () => unknown): unknown }): ContentFailureWorld {
  resetOutputEngineState();
  resetOutputDeliveryStateForTest();
  const db = makeDb(t);
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('ai_trigger_scheduler_enabled', '1')",
  ).run();
  const ts = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO notification_channels (id, name, type, enabled, config_encrypted, created_at, updated_at)
     VALUES (1, '渠道一', 'webhook', 1, '', ?, ?)`,
  ).run(ts, ts);
  const id = addOutput(db, {
    type: 'report',
    title: '内容失败报表',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: '* * * * *',
    delivery: { channelIds: [1] },
    content: '旧正文',
    last: 123,
  });
  const audit: Array<Record<string, unknown>> = [];
  const deliveries: number[] = [];
  const state = { now: new Date(2026, 11, 29, 10, 0, 30).getTime(), mode: 'large' };
  const deps = {
    db,
    clock: () => state.now,
    warn: () => undefined,
    audit: { write: (e: Record<string, unknown>) => audit.push(e) },
    deliverToChannel: (input: { channelId: number }) => {
      deliveries.push(input.channelId);
      return { ok: true, retryable: false, errorKind: '' };
    },
    hooks: {
      overrideContent: () =>
        state.mode === 'large' ? 'x'.repeat(128 * 1024 + 1) : '见 https://evil.example/x',
    },
  };
  return { db, id, audit, deliveries, state, deps };
}

test('AC-04/AC-13 引擎端到端内容失败：每次失败恰 1 条审计（同失败两次 2 条）、保留旧正文、不投递', async (t) => {
  const world = setupContentFailure(t);
  await evaluateOutputs(world.deps);
  world.state.now = new Date(2026, 11, 29, 10, 1, 5).getTime();
  const first = await evaluateOutputs(world.deps);
  assert.equal(first.failed, 1);
  assert.equal(first.generated, 0);
  world.state.now = new Date(2026, 11, 29, 10, 2, 10).getTime();
  const second = await evaluateOutputs(world.deps);
  assert.equal(second.failed, 1, '同一实际失败（content_too_large）再次发生仍计入失败');
  world.state.mode = 'unsafe';
  world.state.now = new Date(2026, 11, 29, 10, 3, 15).getTime();
  const third = await evaluateOutputs(world.deps);
  assert.equal(third.failed, 1);
  assert.equal(third.generated, 0);
  const row = getOutputRow(world.db, world.id);
  assert.equal(row?.content, '旧正文', '失败保留上次正文（不截断、不覆盖）');
  assert.equal(row?.last_generated_at, 123, '失败不更新时间');
  assert.equal(world.deliveries.length, 0, '失败不投递');
  const failed = world.audit.filter((e) => e.action === OUTPUT_AUDIT_ACTIONS.generateFailed);
  assert.deepEqual(
    failed.map((e) => (e.detail as Record<string, unknown>).failureKind),
    ['content_too_large', 'content_too_large', 'content_unsafe'],
    '每次失败恰 1 条：同失败两次 2 条，不同类别再 1 条',
  );
  assert.equal(
    world.audit.some((e) => e.action === OUTPUT_AUDIT_ACTIONS.delivered),
    false,
  );
});
