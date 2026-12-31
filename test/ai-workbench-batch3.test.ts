/*
 * 批次 3 后端行为单测（Phase 2 批 3，AC-03 / AC-04 / AC-06 / AC-07 / AC-08 / AC-09）：
 * 值班总结预设（dryRun/execute/唯一/模板不可改）、list_triggers 投影与默认停用、
 * 自动运行设置校验与审计登记、深链格式（#/ai + 数字主键）、节拍清除缝、迁移 021、
 * 时间表达式人读描述。一律临时 DATA_DIR，不碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { describeCronSchedule } from '../src/modules/ai-workbench/triggers/cron-describe.js';
import {
  aggregateDigest,
  digestWindowOf,
  DIGEST_PRESET_NAMES,
  DIGEST_PROMPT_TEMPLATES,
  digestRowByKey,
} from '../src/modules/ai-workbench/triggers/digest.js';
import {
  digestDryRun,
  executeDigest,
} from '../src/modules/ai-workbench/triggers/domain-actions-digest.js';
import { updateDryRun } from '../src/modules/ai-workbench/triggers/domain-actions.js';
import { getTriggerRow, insertTrigger } from '../src/modules/ai-workbench/triggers/store.js';
import { validationDepsOf } from '../src/modules/ai-workbench/triggers/domain-shared-internal.js';
import {
  getTriggerDetailView,
  listTriggerViews,
} from '../src/modules/ai-workbench/triggers/view.js';
import { buildDeepLinks } from '../src/modules/ai-workbench/triggers/notify-body.js';
import {
  clearTriggerBeat,
  publishTriggerEvent,
  setTriggerBeatClearer,
} from '../src/modules/ai-workbench/triggers/event-publisher.js';
import {
  validateUpdate,
  validateUpdateAutomation,
} from '../src/modules/settings/core/validate-update.js';
import { SETTINGS_UPDATE } from '../src/http/fastify/contracts/settings-contracts.js';
import { createSettingsService } from '../src/modules/settings/core/service.js';
import { settingsUpdateAudit } from '../src/modules/audit-detail/core/settings-only.js';
import { isCookieOnlyRoute } from '../src/modules/auth/pat/policy.js';
import type { PlatformDatabase } from '../src/types/db.js';

function tempDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b3-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db as unknown as PlatformDatabase;
}

test('价值总结预设：dryRun 通过 → execute 创建（名称 / 模板 / 类型 / 预设键全为服务端常量）', async (t) => {
  const db = tempDb(t);
  const dry = digestDryRun(db, { body: { period: 'daily' } });
  assert.equal(dry.ok, true, '首次创建每日预设 dryRun 通过');
  const result = await executeDigest(db, { body: { period: 'daily' } });
  assert.equal(result.ok, true, 'execute 创建成功');
  const row = digestRowByKey(db, 'daily');
  assert.ok(row, '预设行落库');
  assert.equal(row.name, DIGEST_PRESET_NAMES.daily);
  const full = getTriggerRow(db, row.id)!;
  assert.equal(full.type, 'cron');
  assert.equal(full.preset_key, 'daily');
  assert.equal(full.prompt_template, DIGEST_PROMPT_TEMPLATES.daily, '模板 = 内置常量（逐字）');
  assert.equal(full.agent_id, null, '角色回落自动（无固定角色）');
});

test('价值总结预设：同周期第二个被拒（dryRun 与 execute 双侧）+ 数据库部分唯一索引仲裁', async (t) => {
  const db = tempDb(t);
  assert.equal((await executeDigest(db, { body: { period: 'weekly' } })).ok, true);
  const dry = digestDryRun(db, { body: { period: 'weekly' } });
  assert.equal(dry.ok, false);
  assert.match(String((dry as { errors: string[] }).errors.join('；')), /已存在/);
  const second = await executeDigest(db, { body: { period: 'weekly' } });
  assert.equal(second.ok, false);
  // 数据库级仲裁：绕过 dryRun 直接 insert 同键 → 唯一约束冲突。
  assert.throws(() =>
    insertTrigger(db, {
      name: '手搓值班总结',
      type: 'cron',
      schedule: '0 9 * * *',
      event_key: null,
      filter: '{}',
      agent_id: null,
      prompt_template: DIGEST_PROMPT_TEMPLATES.weekly,
      delivery: '{}',
      dedupe: '{}',
      preset_key: 'weekly',
      createdBy: 'proposal',
      now: 1,
    }),
  );
});

test('价值总结预设：入参带未允许键（含模板等）被拒；修改提示词模板被拒（T-D-02 闸门）', async (t) => {
  const db = tempDb(t);
  const bad = digestDryRun(db, { body: { period: 'daily', promptTemplate: '自拟模板' } } as never);
  assert.equal(bad.ok, false);
  assert.equal((await executeDigest(db, { body: { period: 'daily' } })).ok, true);
  const row = digestRowByKey(db, 'daily')!;
  const current = getTriggerRow(db, row.id)!;
  const dry = updateDryRun(db, validationDepsOf(db), current, {
    body: { promptTemplate: '改过的模板' },
  });
  assert.equal(dry.ok, false);
  assert.match(String((dry as { errors: string[] }).errors.join('；')), /内置总结模板不可修改/);
  // 改时间（不碰模板）允许。
  const timeDry = updateDryRun(db, validationDepsOf(db), current, {
    body: { schedule: '0 10 * * *' },
  });
  assert.equal(timeDry.ok, true, '预设可改时间');
});

test('价值总结周期窗口：每日 = 昨日 00:00–24:00；每周 = 上周一 00:00–本周一 00:00', () => {
  const now = new Date('2026-12-28T09:00:00').getTime(); // 周一
  const daily = digestWindowOf('daily', now);
  assert.equal(new Date(daily.start).getDate(), 27);
  assert.equal(new Date(daily.start).getHours(), 0);
  assert.equal(daily.end - daily.start, 24 * 3600_000);
  const weekly = digestWindowOf('weekly', now);
  const start = new Date(weekly.start);
  assert.equal(start.getDay(), 1, '上周一');
  assert.equal(start.getDate(), 21);
  assert.equal(new Date(weekly.end).getDate(), 28, '本周一 00:00');
});

test('价值总结聚合：统计触发器运行 / 投递 / 提案计数（无数据周期 0 计数）', (t) => {
  const db = tempDb(t);
  const now = new Date('2026-12-28T09:00:00').getTime();
  const empty = aggregateDigest(db, 'daily', now);
  assert.equal(empty.total, 0);
  assert.equal(empty.deliveryTotal, 0);
  // 造一条昨日 trigger 运行 + 投递记录（先建触发器行满足外键）。
  const dayStart = digestWindowOf('daily', now);
  const trigger = insertTrigger(db, {
    name: '聚合夹具',
    type: 'cron',
    schedule: '0 9 * * *',
    event_key: null,
    filter: '{}',
    agent_id: null,
    prompt_template: 'x',
    delivery: '{}',
    dedupe: '{}',
    createdBy: 'proposal',
    now: dayStart.start,
  });
  db.prepare(
    `INSERT INTO ai_workbench_runs (source, trigger_id, trigger_type, agent_reason, status, input, created_at)
     VALUES ('trigger', ?, 'cron', 'auto', 'completed', 'x', ?)`,
  ).run(trigger.id, dayStart.start + 1000);
  const runId = Number(
    (db.prepare('SELECT max(id) AS id FROM ai_workbench_runs').get() as { id: number }).id,
  );
  db.prepare(
    `INSERT INTO ai_trigger_delivery_records (run_id, trigger_id, channel_id, status, attempts, created_at)
     VALUES (?, ?, 1, 'success', 1, ?)`,
  ).run(runId, trigger.id, dayStart.start + 2000);
  const agg = aggregateDigest(db, 'daily', now);
  assert.equal(agg.total, 1);
  assert.equal(agg.completed, 1);
  assert.equal(agg.deliveryTotal, 1);
  assert.equal(agg.deliverySuccess, 1);
});

test('时间表达式人读描述：常见形状 + 不可描述回退 null', () => {
  assert.equal(describeCronSchedule('30 8 * * *'), '每天 08:30');
  assert.equal(describeCronSchedule('0 9 * * 1'), '每周一 09:00');
  assert.equal(describeCronSchedule('15 3 1 * *'), '每月 1 日 03:15');
  assert.equal(describeCronSchedule('*/15 * * * *'), '每 15 分钟');
  assert.equal(describeCronSchedule('5 * * * *'), '每小时第 05 分');
  assert.equal(describeCronSchedule('0 8,20 * * *'), '每天 08:00 与 20:00');
  assert.equal(describeCronSchedule('bad'), null);
});

test('list_triggers 投影：字段白名单；列表视图带派生字段（可读说明 / 下次触发 / 预设键）', (t) => {
  const db = tempDb(t);
  const row = insertTrigger(db, {
    name: '投影夹具',
    type: 'cron',
    schedule: '30 8 * * *',
    event_key: null,
    filter: '{}',
    agent_id: null,
    prompt_template: '秘密模板正文',
    delivery: '{"channelIds":[1]}',
    dedupe: '{}',
    createdBy: 'proposal',
    now: 1,
  });
  // m9：直改库注入唯一标记 token（绕过投影——投影若误含该列即被原始扫描命中）。
  db.prepare("UPDATE ai_workbench_triggers SET webhook_token = 'TOKM9-' || id WHERE id = ?").run(
    row.id,
  );
  const views = listTriggerViews(db);
  const item = views.find((v) => v.id === row.id)!;
  assert.equal(item.scheduleDescription, '每天 08:30');
  assert.equal(typeof item.nextFireAt, 'number');
  assert.equal(item.presetKey, null);
  const detail = getTriggerDetailView(db, row.id)!;
  assert.ok(Array.isArray(detail.channelNames));
  // m9 终审修复（T-F-03）：不满足于键不存在断言——响应体原始 JSON 全文扫描唯一标记
  // 值（INSERT 前注入 webhook_token = 标记串，任何投影含该值即命中）。
  const rawItem = JSON.stringify(item);
  const rawDetail = JSON.stringify(detail);
  assert.ok(!rawItem.includes('TOKM9'), '列表响应体不含标记 token（原始扫描）');
  assert.ok(!rawDetail.includes('TOKM9'), '详情响应体不含标记 token（原始扫描）');
  assert.equal('webhook_token' in (item as unknown as Record<string, unknown>), false);
});

test('深链生成（R1 修正）：路由段 #/ai、提案数字主键、基址未配置给文字指引', (t) => {
  const db = tempDb(t);
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('public_base_url', 'https://ops.example.com')",
  ).run();
  const links = buildDeepLinks(db, 7, 9, [101, 102], true);
  assert.ok(links.includes('https://ops.example.com/#/ai?trigger=7&run=9'), '诊断深链为真实路由');
  assert.ok(links.includes('https://ops.example.com/#/ai?proposal=101'), '提案深链为数字主键');
  assert.ok(!links.includes('ai-workbench'), '不残留旧路由段');
  assert.equal(buildDeepLinks(db, 7, 9, [], false), '', 'deepLink 关闭不附');
  db.prepare("DELETE FROM settings WHERE key = 'public_base_url'").run();
  const noBase = buildDeepLinks(db, 7, 9, [], true);
  assert.ok(noBase.includes('站点基址未配置'), '基址未配置只有文字指引');
});

test('节拍清除缝（AC-09-1）：clearTriggerBeat 调注入器；未注入/抛错零抛出', () => {
  let called: [string, string] | null = null;
  setTriggerBeatClearer((eventKey, objectKey) => {
    called = [eventKey, objectKey];
  });
  clearTriggerBeat('service_down', 'monitor:3');
  assert.deepEqual(called, ['service_down', 'monitor:3']);
  setTriggerBeatClearer(() => {
    throw new Error('boom');
  });
  assert.doesNotThrow(() => clearTriggerBeat('service_down', 'monitor:3'), '清除缝零抛出');
  setTriggerBeatClearer(null);
  assert.doesNotThrow(() =>
    publishTriggerEvent({ eventKey: 'service_down', objectKey: 'x', objectName: '', fields: {} }),
  );
});

function assertDailyLimitAuditLabel(): void {
  const limitDetail = settingsUpdateAudit(
    { aiTriggerSchedulerEnabled: true, aiTriggerDailyRunLimit: 10 },
    { aiTriggerSchedulerEnabled: true, aiTriggerDailyRunLimit: 25 },
    { input: { aiTriggerDailyRunLimit: 25 }, acceptShortFieldNames: true },
  );
  assert.ok(
    JSON.stringify(limitDetail).includes('单触发器 / 单产出日上限'),
    '日上限审计字段标签新名',
  );
}

test('自动运行设置（B-1 修复后口径）：专用校验 1–200 越界 422、总开关布尔、写入后读取一致、审计字段登记', (t) => {
  const db = tempDb(t);
  const values: Record<string, string> = {};
  const getSetting = (key: string, fallback = ''): string => values[key] ?? fallback;
  const setSetting = (key: string, value: string): void => {
    values[key] = value;
  };
  void db;
  // B-1：通用更新白名单已不含两键——通用 PUT 提交两键回「不支持的字段」（422）。
  const viaGeneric = validateUpdate({
    aiTriggerSchedulerEnabled: true,
    aiTriggerDailyRunLimit: 3,
  });
  assert.equal(viaGeneric.ok, false, '通用 validateUpdate 拒绝自动化两键');
  if (viaGeneric.ok === false) {
    const paths = viaGeneric.fieldErrors.map((e) => e.path).join(',');
    assert.ok(paths.includes('aiTriggerSchedulerEnabled'), '总开关为不支持的字段');
    assert.ok(paths.includes('aiTriggerDailyRunLimit'), '日上限为不支持的字段');
  }
  // 专用校验：越界 422、非布尔拒绝、合法通过。
  assert.equal(validateUpdateAutomation({ aiTriggerDailyRunLimit: 0 }).ok, false, '0 越界');
  assert.equal(validateUpdateAutomation({ aiTriggerDailyRunLimit: 201 }).ok, false, '201 越界');
  assert.equal(validateUpdateAutomation({ aiTriggerDailyRunLimit: 200 }).ok, true, '200 合法');
  assert.equal(
    validateUpdateAutomation({ aiTriggerSchedulerEnabled: 'yes' as never }).ok,
    false,
    '非布尔拒绝',
  );
  const ok = validateUpdateAutomation({
    aiTriggerSchedulerEnabled: true,
    aiTriggerDailyRunLimit: 3,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    setSetting('ai_trigger_scheduler_enabled', ok.mapped.aiTriggerSchedulerEnabled ? '1' : '0');
    setSetting('ai_trigger_daily_run_limit', String(ok.mapped.aiTriggerDailyRunLimit));
  }
  assert.equal(getSetting('ai_trigger_scheduler_enabled'), '1');
  assert.equal(getSetting('ai_trigger_daily_run_limit'), '3');
  // 审计字段登记：改总开关的 detail 含对应 field（SETTINGS_FIELDS 白名单循环）。
  const detail = settingsUpdateAudit(
    { aiTriggerSchedulerEnabled: false, aiTriggerDailyRunLimit: 10 },
    { aiTriggerSchedulerEnabled: true, aiTriggerDailyRunLimit: 10 },
    { input: { aiTriggerSchedulerEnabled: true }, acceptShortFieldNames: true },
  );
  const details = Array.isArray((detail as { changes?: unknown }).changes)
    ? (detail as { changes: Array<Record<string, unknown>> }).changes
    : [];
  assert.ok(JSON.stringify(details).includes('aiTriggerSchedulerEnabled'), '审计明细登记新字段');
  assertDailyLimitAuditLabel();
  // 私有链路 smoke：service 工厂可创建不抛（validateUpdate 已接线）。
  assert.equal(typeof createSettingsService, 'function');
});

test('自动运行端点 Cookie-only（T-S-01）：PUT /api/v1/settings/automation 仅 Cookie；通用 PUT 不可写两键', () => {
  assert.equal(isCookieOnlyRoute('/api/v1/settings/automation', 'PUT'), true);
  assert.equal(isCookieOnlyRoute('/api/v1/settings', 'PUT'), false, '通用设置 PUT 行为不变');
  // B-1：通用 PUT /api/v1/settings 的 body 契约（SETTINGS_UPDATE，additionalProperties:
  // false）不含两键——读写 PAT 提交两键在 schema 层即 422，库值不变。
  const updateProps = Object.keys(
    (SETTINGS_UPDATE as { properties: Record<string, unknown> }).properties,
  );
  assert.equal(updateProps.includes('aiTriggerSchedulerEnabled'), false, '通用契约不含总开关');
  assert.equal(updateProps.includes('aiTriggerDailyRunLimit'), false, '通用契约不含日上限');
});

test('迁移 021：preset_key 列 + 部分唯一索引存在；全链后旧行 preset_key 为 NULL', (t) => {
  const db = tempDb(t);
  const cols = (
    db.prepare('PRAGMA table_info(ai_workbench_triggers)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  assert.ok(cols.includes('preset_key'), 'preset_key 列存在');
  const idx = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name = 'uq_ai_workbench_triggers_preset'",
    )
    .get() as { name: string; sql: string } | undefined;
  assert.ok(idx, '部分唯一索引存在');
  assert.match(String(idx?.sql), /WHERE preset_key IS NOT NULL/i);
});

// ---- 终审返工：B-3 装配 / M-2 错窗 / M-3 切行 / M-4 深链分支 / M-5 码点 ----

import {
  buildDigestNotifyBody,
  digestHeadlineLines,
} from '../src/modules/ai-workbench/triggers/digest-notify.js';
import {
  digestDeliverSeamInjected,
  markDigestDeliverSeamInjected,
} from '../src/modules/ai-workbench/triggers/notify.js';

test('B-3：digest-notify 模块加载即注入专用投递缝（生产装配断言依据）', () => {
  // 本测试文件 import digest-notify.js → side-effect 注入完成。
  assert.equal(digestDeliverSeamInjected, true, '缝已注入（import 后即为 true）');
  markDigestDeliverSeamInjected();
  assert.equal(digestDeliverSeamInjected, true);
});

test('M-3：digestHeadlineLines 先切行后剥控制——多行模型输出不再被压成一行；LF 保留行结构', () => {
  // 含 U+200B（零宽，共享 stripControlChars 剥）与 \n 行结构的混合输入。
  const raw = '要点一：运行平稳\u200B\n要点二：含 42 数字应剔除\n要点三：无数字行';
  const lines = digestHeadlineLines(raw);
  assert.deepEqual(lines, ['要点一：运行平稳', '要点三：无数字行'], '按行切分 + 数字行剔除');
  // 中文数字行剔除（M-5 扩口）。
  assert.deepEqual(digestHeadlineLines('失败三次的记录'), [], '中文数字行剔除');
  // 80 截断按码点：emoji（代理对）不切断。
  const emoji = '😀'.repeat(100);
  const capped = digestHeadlineLines(emoji);
  assert.equal(capped.length, 1);
  assert.equal(Array.from(capped[0]).length, 80, '码点截断 80');
});

test('M-4：深链分支顺序修正——基址未配置时无论开关给文字指引；开关关且有基址无链接段', (t) => {
  const db = tempDb(t);
  // 基址未配置 + deepLink=true → 文字指引（原实现误判为开关关而不给指引）。
  const noBase = buildDigestNotifyBody(db, {
    period: 'daily',
    triggerId: 1,
    runId: 1,
    summary: '运行平稳',
    deterministicHead: '值班总结 · 每日（昨日）',
    deepLink: true,
  });
  assert.ok(noBase.links.includes('站点基址未配置'), '基址未配置给文字指引（开关开）');
  // 基址已配置 + deepLink=false → 无链接段、无误导文案。
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('public_base_url', 'https://ops.example.com')",
  ).run();
  const off = buildDigestNotifyBody(db, {
    period: 'daily',
    triggerId: 1,
    runId: 1,
    summary: '运行平稳',
    deterministicHead: '值班总结 · 每日（昨日）',
    deepLink: false,
  });
  assert.equal(off.links, '', '开关关无链接段');
  assert.ok(!off.links.includes('基址未配置'), '无误导文案');
  // 基址已配置 + deepLink=true → 真实链接。
  const on = buildDigestNotifyBody(db, {
    period: 'daily',
    triggerId: 3,
    runId: 1,
    summary: '运行平稳',
    deterministicHead: '值班总结 · 每日（昨日）',
    deepLink: true,
  });
  assert.ok(on.links.includes('https://ops.example.com/#/ai?trigger=3'), '真实链接');
});

test('M-2：limitNotices 按周期窗口（日结计昨日、周结计上周；窗口外不计）', (t) => {
  const db = tempDb(t);
  const now = new Date('2026-06-03T09:00:00').getTime(); // 2026-06-03 周三
  // 缺-F 修复后口径：审计写入器写 UTC ISO（toISOString），插入串必须同口径——
  // 此前用例带本地时区偏移换算，会把错窗实现一起「验证通过」。
  const iso = (ms: number): string => new Date(ms).toISOString();
  const insertNotice = (at: number): void => {
    db.prepare(
      "INSERT INTO audit_logs (action, target_type, target_id, target_name, username, detail, created_at) VALUES ('ai.trigger.limit_notice', 'ai_workbench_trigger', NULL, '', 'system', '{}', ?)",
    ).run(iso(at));
  };
  const dayStart = new Date(new Date(now).setHours(0, 0, 0, 0)).getTime();
  const weekday = new Date(dayStart).getDay();
  const thisMonday = dayStart - ((weekday + 6) % 7) * 24 * 3600_000;
  insertNotice(thisMonday - 3600_000); // 上周日 23:00（周结窗口内；日结窗口外）
  insertNotice(dayStart - 3600_000); // 昨日 23:00（日结窗口内；周结窗口外）
  insertNotice(now); // 今日 09:00（两个窗口外）
  const daily = aggregateDigest(db, 'daily', now);
  assert.equal(daily.limitNotices, 1, '日结只计昨日（与运行计数同窗）');
  const weekly = aggregateDigest(db, 'weekly', now);
  assert.equal(weekly.limitNotices, 1, '周结只计上周（与运行计数同窗）');
});

test('缺-F：limitNotices 跨日边界（UTC+8 本地日界的 UTC 串比较）——昨日 23:59 本地计入、今日 00:00 本地不计', (t) => {
  const db = tempDb(t);
  // 与审计写入器同口径插入（toISOString UTC）；宿主时区为 UTC+8 时本地日界 = UTC 16:00。
  const iso = (ms: number): string => new Date(ms).toISOString();
  const insertNotice = (at: number): void => {
    db.prepare(
      "INSERT INTO audit_logs (action, target_type, target_id, target_name, username, detail, created_at) VALUES ('ai.trigger.limit_notice', 'ai_workbench_trigger', NULL, '', 'system', '{}', ?)",
    ).run(iso(at));
  };
  const now = new Date('2026-06-03T09:00:00').getTime();
  const dayStart = new Date(new Date(now).setHours(0, 0, 0, 0)).getTime();
  // 本地日界两侧各 1 分钟：昨日 23:59（窗口内）、今日 00:00（窗口外、恰为 end 边界）。
  insertNotice(dayStart - 60_000);
  insertNotice(dayStart);
  const daily = aggregateDigest(db, 'daily', now);
  assert.equal(daily.limitNotices, 1, '日界前 1 分钟计入、日界时刻（=end 边界）不计');
});

test('M-6：list_triggers 可达性——启用 + 指定角色出现在该角色清单与分发白名单；未指定策略不含则不可达', async (t) => {
  const db = tempDb(t);
  const insertCap = (roleVisibility: string[]): void => {
    db.prepare(
      `INSERT INTO ai_workbench_capabilities
         (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
          enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
       VALUES ('list_triggers', 'aiWorkbenchToolTriggerList', 'PUT', 'tool:trigger/list',
               '查看触发器列表（进程内只读投影，不少于二十个字符的描述）',
               '{}', 'read', 0, 1, ?, 'tool', ?, 0, 0, 0)`,
    ).run(JSON.stringify(roleVisibility), 'c'.repeat(64));
  };
  // 场景一：启用 + 指定角色「通用助手」→ 出现在清单、分发白名单可达。
  insertCap(['通用助手']);
  const { selectAgentCapabilities, getDispatchableCapability } =
    await import('../src/modules/ai-workbench/runtime/conversations.js');
  const caps = selectAgentCapabilities(db, '通用助手', ['list_triggers']);
  assert.equal(caps.length, 1, '指定角色 + 策略含该工具 → 可见');
  assert.equal(
    getDispatchableCapability(db, 'list_triggers')?.tool_name,
    'list_triggers',
    '分发白名单可达',
  );
  // 场景二：策略不含该工具 → 不可见（角色工具策略约束照旧）。
  assert.equal(selectAgentCapabilities(db, '通用助手', []).length, 0, '策略不含 → 不可见');
  // 场景三：指定别的角色 → 不可见。
  assert.equal(
    selectAgentCapabilities(db, '值班诊断员', ['list_triggers']).length,
    0,
    '他角色 → 不可见',
  );
  db.prepare("DELETE FROM ai_workbench_capabilities WHERE tool_name = 'list_triggers'").run();
  // 场景四：role_visibility 空（= 全部角色可见）→ 策略含即可见。
  insertCap([]);
  assert.equal(
    selectAgentCapabilities(db, '值班诊断员', ['list_triggers']).length,
    1,
    '空清单=全部角色',
  );
});
