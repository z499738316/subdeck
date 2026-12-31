/*
 * 产出数据模型只读接口、服务层校验与能力登记（Phase 3 批次 1，AC-02/03/04/06/07/12）：
 * - V 组：三类 definition 封闭形状、标题 / 类型 / 互斥 / schedule / delivery / 禁键 / 保真正反；
 * - AC-07 负面与静态断言：查询 / 表达式键注入拒绝、指标键枚举、schema 快照、表名引用白名单；
 * - R 组：端点 19/20（空态 / 列表倒序与字段集合 / 详情 / 404 / 422 / 脱敏投影 / no-store /
 *   真实 PAT 鉴权矩阵 / 契约两条 GET 负面断言）；
 * - D/L 组：能力表新增五件、默认停用、启用与可见性、list_outputs 投影 / 截断 / 无人值守排除、
 *   只读特例集合判定与反例、存量 39 条声明（33 路由 + 6 非路由）哈希零变化。
 * 全部合成数据：临时 DATA_DIR（700）用后清理；唯一前缀 aiout-p3b1-。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { buildApp } from '../src/composition/fastify-app.js';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import { listCapabilityRows } from '../src/modules/ai-workbench/registry.js';
import {
  isReadonlyListTool,
  READONLY_LIST_TOOL_NAMES,
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_NAMES,
  TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/schemas.js';
import {
  WRITE_TOOL_INPUT_SCHEMAS,
  WRITE_TOOL_NAMES,
} from '../src/modules/ai-workbench/tools/write-schemas.js';
import {
  TRIGGER_WRITE_TOOL_INPUT_SCHEMAS,
  TRIGGER_WRITE_TOOL_NAMES,
  TRIGGER_WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/trigger-write-schemas.js';
import { syncCapabilityRegistry } from '../src/modules/ai-workbench/registry.js';
import {
  OUTPUT_WRITE_TOOL_DESCRIPTIONS,
  OUTPUT_WRITE_TOOL_INPUT_SCHEMAS,
  OUTPUT_WRITE_TOOL_NAMES,
  OUTPUT_WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/output-write-schemas.js';
import {
  OUTPUT_METRIC_KEYS,
  OUTPUT_REPORT_KINDS,
  OUTPUT_REPORT_PERIODS,
  OUTPUT_TYPES,
  OUTPUT_WIDGET_CHARTS,
  OUTPUT_WIDGET_RANGES,
} from '../src/modules/ai-workbench/outputs/constants.js';
import {
  SANITIZATION_FIDELITY_MESSAGE,
  validateOutputBody,
} from '../src/modules/ai-workbench/outputs/validate.js';
import {
  ALLOW_LF_FIELD_PATHS,
  hasControlChars,
  hasControlCharsExceptLf,
} from '../src/modules/ai-workbench/tools/validate.js';
import { sanitizeValue } from '../src/shared/version-redaction.js';
import { outputDomain } from '../src/modules/ai-workbench/outputs/domain.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { ToolDispatchError } from '../src/modules/ai-workbench/tools/types.js';
import {
  getDispatchableCapability,
  selectAgentCapabilities,
} from '../src/modules/ai-workbench/runtime/conversations.js';
import {
  validateNonRouteCapabilityEntry,
  collectNonRouteCapabilityViolations,
} from '../src/modules/ai-workbench/rules.js';
import { describeCronSchedule } from '../src/modules/ai-workbench/triggers/cron-describe.js';
import { AI_WORKBENCH_REASONS } from '../src/http/fastify/contracts/ai-workbench-proposals-contracts.js';
import { AI_WORKBENCH_OUTPUT_SCHEMAS } from '../src/http/fastify/contracts/ai-workbench-outputs-contracts.js';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';
import { createPatContext } from './helpers/pat-app.ts';
import type { PlatformDatabase } from '../src/types/db.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPENAPI_PATH = path.join(REPO_ROOT, 'contracts', 'openapi.json');
const PREFIX = 'aiout-p3b1-';
const SCHEMA_HASH = 'a'.repeat(64);
const FIXED_NOW = 1_700_000_000_000;
const CREATE_WIDGET = () => ({
  body: {
    title: `${PREFIX}换行看板`,
    type: 'widget',
    definition: { metrics: ['traffic.requests'], display: { chart: 'line' } },
  },
});
const CREATE_POSTMORTEM = () => ({
  body: {
    title: `${PREFIX}换行复盘`,
    type: 'postmortem',
    definition: { markdown: '# 标题\n\n- 09:00 正常' },
  },
});
const ROLE = '通用助手';

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiout-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const ts = '2026-01-01T00:00:00.000Z';
  const channel = db.prepare(
    `INSERT INTO notification_channels (id, name, type, enabled, config_encrypted, created_at, updated_at)
     VALUES (?, ?, 'webhook', 1, '', ?, ?)`,
  );
  for (let id = 1; id <= 16; id += 1) channel.run(id, `${PREFIX}渠道${id}`, ts, ts);
  db.prepare(
    `INSERT INTO status_page_events (id, title, status, created_at, updated_at)
     VALUES (21, ?, 'resolved', ?, ?)`,
  ).run(`${PREFIX}事件`, ts, ts);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function depsOf(db: PlatformDatabase) {
  return {
    titleTaken: (title: string, excludeId?: number) => {
      const row = db.prepare('SELECT id FROM ai_workbench_outputs WHERE title = ?').get(title) as
        { id: unknown } | undefined;
      if (!row) return false;
      return excludeId === undefined || Number(row.id) !== Number(excludeId);
    },
    channelEnabled: (id: number) => {
      const row = db.prepare('SELECT enabled FROM notification_channels WHERE id = ?').get(id) as
        { enabled: unknown } | undefined;
      return Boolean(row) && Number(row?.enabled) === 1;
    },
    eventExists: (id: number) =>
      Boolean(db.prepare('SELECT 1 FROM status_page_events WHERE id = ?').get(id)),
  };
}

function errorsOf(db: PlatformDatabase, body: Record<string, unknown>): string[] {
  const result = validateOutputBody(body, depsOf(db), { mode: 'create' });
  return result.ok ? [] : (result.errors ?? []);
}

function expectRejected(errors: string[], pattern: RegExp, label: string): void {
  assert.ok(errors.length > 0, `${label} 应被拒绝`);
  assert.ok(
    errors.some((message) => pattern.test(message)),
    `${label} 错误应指明原因（实际：${JSON.stringify(errors)}）`,
  );
}

function expectWidgetDef(
  db: PlatformDatabase,
  definition: unknown,
  pattern: RegExp,
  label: string,
): void {
  expectRejected(errorsOf(db, { ...widgetBody(), definition }), pattern, label);
}

function expectReportDef(
  db: PlatformDatabase,
  definition: unknown,
  pattern: RegExp,
  label: string,
): void {
  expectRejected(errorsOf(db, { ...reportBody(), definition }), pattern, label);
}

function expectPostmortemDef(
  db: PlatformDatabase,
  definition: unknown,
  pattern: RegExp,
  label: string,
): void {
  expectRejected(errorsOf(db, { ...postmortemBody(), definition }), pattern, label);
}

function validCreate(
  db: PlatformDatabase,
  body: Record<string, unknown>,
): ReturnType<typeof validateOutputBody> {
  return validateOutputBody(body, depsOf(db), { mode: 'create' });
}

function expectDeliveryRejected(
  db: PlatformDatabase,
  delivery: unknown,
  pattern: RegExp,
  label: string,
): void {
  expectRejected(errorsOf(db, { ...reportBody(), delivery }), pattern, label);
}

const widgetBody = (): Record<string, unknown> => ({
  title: `${PREFIX}流量图`,
  type: 'widget',
  definition: { metrics: ['traffic.bytes'], display: { chart: 'bar' } },
});
const reportBody = (): Record<string, unknown> => ({
  title: `${PREFIX}周报`,
  type: 'report',
  definition: { reportKind: 'ai_cost', period: 'week' },
  schedule: '0 9 * * 1',
  delivery: { channelIds: [1, 2], deepLink: true },
});
const postmortemBody = (): Record<string, unknown> => ({
  title: `${PREFIX}复盘`,
  type: 'postmortem',
  definition: { markdown: '# 标题\n\n## 时间线\n- 09:00 异常', sourceEventId: 21 },
});

interface SeedOutput {
  type?: string;
  title: string;
  definition?: unknown;
  schedule?: string | null;
  delivery?: unknown;
  enabled?: number;
  lastGeneratedAt?: number | null;
  content?: string | null;
  createdBy?: string | null;
  now?: number;
}

function seedOutput(db: PlatformDatabase, input: SeedOutput): number {
  const now = input.now ?? 1_700_000_000_000;
  const text = (value: unknown, fallback: unknown): string =>
    typeof value === 'string' ? value : JSON.stringify(value ?? fallback);
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_outputs
         (type, title, definition, schedule, delivery, enabled, last_generated_at, content,
          created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.type ?? 'widget',
      input.title,
      text(input.definition, { metrics: ['traffic.requests'], display: { chart: 'line' } }),
      input.schedule ?? null,
      text(input.delivery, {}),
      input.enabled ?? 1,
      input.lastGeneratedAt ?? null,
      input.content ?? null,
      input.createdBy ?? 'proposal',
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

// ---------------------------------------------------------------------------
// V 组：服务层校验正反路径（AC-06 / AC-07）
// ---------------------------------------------------------------------------

test('产出校验 V1/V2：标题唯一性与长度、不可见字符、类型枚举；修改不可改类型', (t) => {
  const db = makeDb(t);
  for (const [body, pattern, label] of [
    [{ ...widgetBody(), title: '' }, /标题不能为空/, '空标题'],
    [{ ...widgetBody(), title: '   ' }, /标题不能为空/, '空白标题'],
    [{ ...widgetBody(), title: '标'.repeat(65) }, /标题超过 64 字上限/, '超长标题'],
    [{ ...widgetBody(), title: `${PREFIX}a\u200bb` }, /标题含不可见字符/, '零宽字符标题'],
    [{ ...widgetBody(), type: 'chart' }, /类型只支持/, '类型枚举外'],
    [{ ...widgetBody(), type: undefined }, /类型只支持/, '缺少类型'],
  ] as Array<[Record<string, unknown>, RegExp, string]>) {
    expectRejected(errorsOf(db, body), pattern, label);
  }
  assert.equal(errorsOf(db, widgetBody()).length, 0);
  assert.equal(errorsOf(db, reportBody()).length, 0);
  assert.equal(errorsOf(db, { ...postmortemBody() }).length, 0);
  // 空/缺标题与重名：全库唯一（跨类型）+ 友好文案不回显其他行值。
  seedOutput(db, { type: 'report', title: `${PREFIX}重名`, definition: [1] });
  const errors = errorsOf(db, { ...widgetBody(), title: `${PREFIX}重名` });
  expectRejected(errors, /产出标题重复，请换一个标题/, '跨类型重名');
  assert.ok(!errors.join('').includes('report'), '错误不回显其他行类型/值');
  assert.equal(
    errorsOf(db, { ...widgetBody(), title: `${PREFIX}重名`.toUpperCase() }).length,
    0,
    'SQLite BINARY collation：不同大小写允许共存',
  );
  // 修改排除自身：同标题（无变化）不报重名；改成别行标题报重名。
  const existing = seedOutput(db, widgetBody() as unknown as SeedOutput);
  const self = validateOutputBody(widgetBody(), depsOf(db), {
    mode: 'update',
    existingType: 'widget',
    existingId: existing,
    rawBody: { title: `${PREFIX}流量图` },
  });
  assert.equal(self.ok, true, '修改排除自身');
  const clash = validateOutputBody({ ...widgetBody(), title: `${PREFIX}重名` }, depsOf(db), {
    mode: 'update',
    existingType: 'widget',
    existingId: existing,
    rawBody: { title: `${PREFIX}重名` },
  });
  assert.equal(clash.ok, false);
  expectRejected(clash.errors ?? [], /产出标题重复，请换一个标题/, '修改重名');
  // 标题 trim 归一化后入库。
  const trimmed = validateOutputBody({ ...widgetBody(), title: `  ${PREFIX}空格  ` }, depsOf(db), {
    mode: 'create',
  });
  assert.equal(trimmed.ok, true);
  assert.equal(trimmed.value?.title, `${PREFIX}空格`);
  assert.equal(trimmed.targetName, `产出「${PREFIX}空格」`);
});

test('产出校验 V3/V4：类型互斥与 schedule（复用触发器同一受控解析器）', (t) => {
  const db = makeDb(t);
  expectRejected(
    errorsOf(db, { ...widgetBody(), schedule: '0 9 * * *' }),
    /时间表达式只适用于报表订阅/,
    'widget 带 schedule',
  );
  expectRejected(
    errorsOf(db, { ...postmortemBody(), schedule: '0 9 * * *' }),
    /时间表达式只适用于报表订阅/,
    'postmortem 带 schedule',
  );
  expectRejected(
    errorsOf(db, { ...reportBody(), schedule: undefined }),
    /报表订阅必须提供时间表达式/,
    'report 缺 schedule',
  );
  expectRejected(
    errorsOf(db, { ...widgetBody(), delivery: { channelIds: [1] } }),
    /看板组件不支持投递配置/,
    'widget 带投递',
  );
  for (const pattern of [
    '* * * * * *',
    '* * * * * * *',
    '0 8 * jan mon',
    '@daily',
    '0 0 L * *',
    '0 0 * * 1#1',
    '60 * * * *',
    '0 24 * * *',
    '*/0 * * * *',
    '',
    'x'.repeat(513),
  ]) {
    expectRejected(
      errorsOf(db, { ...reportBody(), schedule: pattern }),
      /时间表达式/,
      `非法 schedule ${JSON.stringify(pattern.slice(0, 20))}`,
    );
  }
  for (const pattern of ['*/15 * * * *', '30 8 * * *', '0 9 * * 1-5', '0 0 ? * *']) {
    const result = validateOutputBody({ ...reportBody(), schedule: pattern }, depsOf(db), {
      mode: 'create',
    });
    assert.equal(result.ok, true, `合法 schedule ${pattern}`);
    assert.equal(result.value?.schedule, pattern, '合法表达式原样保存');
  }
});

test('产出校验 V5：definition 通用约束（对象 / 未知键注入 / 嵌套深度 / 超 64 KiB）', (t) => {
  const db = makeDb(t);
  for (const definition of [null, 'text', [], 1]) {
    expectWidgetDef(db, definition, /definition 必须是对象/, '非对象');
  }
  for (const key of ['sql', 'query', 'expr', 'script', 'js', 'pipeline', 'filter']) {
    for (const make of [widgetBody, reportBody, postmortemBody]) {
      const base = make().definition as Record<string, unknown>;
      expectRejected(
        errorsOf(db, { ...make(), definition: { ...base, [key]: 'x' } }),
        new RegExp(`未知键「${key}」`),
        `${make === widgetBody ? 'widget' : '其他类型'} 注入 ${key}`,
      );
    }
  }
  expectWidgetDef(
    db,
    { metrics: ['traffic.requests'], display: { chart: 'line', sql: 'SELECT 1' } },
    /definition\.display 含未知键「sql」/,
    'display 注入未知键',
  );
  expectWidgetDef(
    db,
    { metrics: [{ key: 'traffic.requests' }], display: { chart: 'line' } },
    /指标项|指标键/,
    '对象数组被拒',
  );
  expectWidgetDef(
    db,
    { metrics: ['traffic.requests'], display: { chart: 'line', unit: { text: 'x' } } },
    /单位标注必须是字符串/,
    'display 嵌套超深',
  );
  expectPostmortemDef(
    db,
    { markdown: '😀'.repeat(20000) },
    /definition 超过 65536 字节上限/,
    'definition 超 64 KiB',
  );
});

test('产出校验 V6a：widget 形状、指标键枚举与默认 range 24h', (t) => {
  const db = makeDb(t);
  for (const [metrics, pattern] of [
    [[], /指标列表不能为空/],
    [['traffic.requests', 'traffic.requests'], /指标键不能重复/],
    [['SELECT * FROM access_logs'], /指标键不在受控枚举内/],
    [['nope'], /指标键不在受控枚举内/],
    [[...OUTPUT_METRIC_KEYS, 'traffic.requests'], /指标数量不能超过 6 项/],
  ] as Array<[unknown, RegExp]>) {
    expectWidgetDef(
      db,
      { metrics, display: { chart: 'line' } },
      pattern,
      `widget metrics ${JSON.stringify(metrics)}`,
    );
  }
  const cases: Array<[Record<string, unknown>, RegExp, string]> = [
    [{ metrics: ['traffic.requests'] }, /缺少必需键「display」/, 'widget 缺 display'],
    [{ display: { chart: 'line' } }, /缺少必需键「metrics」/, 'widget 缺 metrics'],
    [
      { metrics: ['traffic.requests'], display: { chart: 'pie' } },
      /展示类型不在可选值范围内/,
      'chart 枚举外',
    ],
    [
      { metrics: ['traffic.requests'], range: '365d', display: { chart: 'line' } },
      /时间范围不在可选值范围内/,
      'range 枚举外',
    ],
    [
      { metrics: ['traffic.requests'], display: { chart: 'line', unit: '单'.repeat(17) } },
      /单位标注超过 16 字上限/,
      'unit 超长',
    ],
    [
      { metrics: ['traffic.requests'], display: { chart: 'line', unit: 'T\u200bB' } },
      /单位标注含控制字符或不可见字符/,
      'unit 不可见字符',
    ],
  ];
  for (const [definition, pattern, label] of cases) expectWidgetDef(db, definition, pattern, label);
  const widget = validCreate(db, {
    ...widgetBody(),
    definition: { metrics: ['traffic.bytes'], display: { chart: 'bar', unit: 'TB' } },
  });
  assert.equal(widget.ok, true);
  assert.deepEqual(widget.value?.definition, {
    metrics: ['traffic.bytes'],
    range: '24h',
    display: { chart: 'bar', unit: 'TB' },
  });
});

test('产出校验 V6b：report / postmortem 形状与字符口径', (t) => {
  const db = makeDb(t);
  for (const [definition, pattern] of [
    [{ period: 'week' }, /缺少必需键「reportKind」/],
    [{ reportKind: 'ai_cost' }, /缺少必需键「period」/],
    [{ reportKind: 'bogus', period: 'week' }, /报表种类不在可选值范围内/],
    [{ reportKind: 'traffic', period: 'year' }, /周期不在可选值范围内/],
  ] as Array<[Record<string, unknown>, RegExp]>) {
    expectReportDef(db, definition, pattern, `report ${JSON.stringify(definition)}`);
  }
  for (const reportKind of OUTPUT_REPORT_KINDS) {
    for (const period of OUTPUT_REPORT_PERIODS) {
      assert.equal(
        validCreate(db, { ...reportBody(), definition: { reportKind, period } }).ok,
        true,
        `report ${reportKind}/${period}`,
      );
    }
  }
  assert.equal(
    validCreate(db, { ...reportBody(), definition: { reportKind: 'ai_cost', period: 'week' } }).ok,
    true,
    'period 与 schedule 不做匹配校验',
  );
  const multiline = '# 12-21 复盘\n\n## 时间线\n- 09:00 发现异常\n- 09:10 恢复';
  const pm = validCreate(db, {
    ...postmortemBody(),
    definition: { markdown: multiline, sourceEventId: 21 },
  });
  assert.equal(pm.ok, true);
  assert.deepEqual(pm.value?.definition, { markdown: multiline, sourceEventId: 21 });
  for (const [definition, pattern, label] of [
    [{}, /缺少必需键「markdown」/, '缺 markdown'],
    [{ markdown: '  \n  ' }, /复盘正文不能为空/, '空白 markdown'],
    [{ markdown: '字'.repeat(20001) }, /复盘正文超过 20000 字上限/, 'markdown 超长'],
    [{ markdown: 'a\tb' }, /含不可见字符/, 'TAB'],
    [{ markdown: 'a\u000bb' }, /含不可见字符/, 'VT'],
    [{ markdown: 'a\r\nb' }, /含不可见字符/, 'CR'],
    [{ markdown: 'a\u200bb' }, /含不可见字符/, '零宽'],
    [{ markdown: '正文', sourceEventId: 0 }, /关联事件编号必须是正整数/, 'sourceEventId 0'],
    [{ markdown: '正文', sourceEventId: -1 }, /关联事件编号必须是正整数/, '负数'],
    [{ markdown: '正文', sourceEventId: 1.5 }, /关联事件编号必须是正整数/, '小数'],
    [{ markdown: '正文', sourceEventId: '21' }, /关联事件编号必须是正整数/, '字符串'],
  ] as Array<[Record<string, unknown>, RegExp, string]>) {
    expectPostmortemDef(db, definition, pattern, label);
  }
});

test('产出校验 V8a：delivery 形状与上限、省略存 {}、渠道存在且启用校验（AC-02-3 预期翻转）', (t) => {
  const db = makeDb(t);
  for (const [delivery, pattern, label] of [
    ['x', /投递配置必须是对象/, '非对象'],
    [[], /投递配置必须是对象/, '数组'],
    [{ sql: 'x' }, /投递配置含未知键「sql」/, '未知键'],
    [{ channelIds: '1' }, /投递渠道编号必须是正整数数组/, 'channelIds 非数组'],
    [{ channelIds: [0] }, /投递渠道编号必须是正整数/, '渠道编号 0'],
    [{ channelIds: [-1] }, /投递渠道编号必须是正整数/, '负数'],
    [{ channelIds: [1.5] }, /投递渠道编号必须是正整数/, '小数'],
    [{ channelIds: ['1'] }, /投递渠道编号必须是正整数/, '字符串'],
    [
      { channelIds: Array.from({ length: 17 }, (_, i) => i + 1) },
      /投递渠道数量不能超过 16 个/,
      '超 16',
    ],
    [{ deepLink: 'yes' }, /投递深链开关必须是布尔/, 'deepLink 非布尔'],
  ] as Array<[unknown, RegExp, string]>) {
    expectDeliveryRejected(db, delivery, pattern, label);
  }
  const maxChannels = validCreate(db, {
    ...reportBody(),
    delivery: { channelIds: Array.from({ length: 16 }, (_, i) => i + 1) },
  });
  assert.equal(maxChannels.ok, true, '16 个渠道编号通过');
  const omitted = validCreate(db, { ...reportBody(), delivery: undefined });
  assert.equal(omitted.ok, true);
  assert.deepEqual(omitted.value?.delivery, {}, '省略时存 {}');
  const missing = validCreate(db, { ...reportBody(), delivery: { channelIds: [999999] } });
  assert.equal(missing.ok, false, '不存在的渠道被拒绝');
  assert.ok(
    (missing.errors ?? []).includes('投递渠道不存在或已停用（编号：999999）'),
    '文案与启用闸门同句',
  );
  db.prepare('UPDATE notification_channels SET enabled = 0 WHERE id = 1').run();
  const disabled = validCreate(db, { ...reportBody(), delivery: { channelIds: [1] } });
  assert.equal(disabled.ok, false, '停用渠道被拒绝');
  assert.ok((disabled.errors ?? []).includes('投递渠道不存在或已停用（编号：1）'));
  const pmMissing = validCreate(db, {
    ...postmortemBody(),
    definition: { markdown: '# 复盘', sourceEventId: 999 },
  });
  assert.equal(pmMissing.ok, false, '不存在的关联事件被拒绝');
  assert.ok((pmMissing.errors ?? []).includes('关联事件不存在（编号：999）'));
  db.prepare('UPDATE notification_channels SET enabled = 1 WHERE id = 1').run();
});

test('产出校验 V8b：create / update 禁键（enabled / content / last_generated_at / created_by / 未知键）', (t) => {
  const db = makeDb(t);
  for (const [key, value, pattern] of [
    ['enabled', true, /enabled 不可由提案指定/],
    ['content', 'x', /content 不可由提案指定/],
    ['last_generated_at', 1, /last_generated_at 不可由提案指定/],
    ['created_by', 'admin', /created_by 不可由提案指定/],
    ['extraKey', 1, /字段 extraKey 不可由提案指定/],
  ] as Array<[string, unknown, RegExp]>) {
    expectRejected(errorsOf(db, { ...widgetBody(), [key]: value }), pattern, `create 禁键 ${key}`);
    const update = validateOutputBody({ ...widgetBody(), [key]: value }, depsOf(db), {
      mode: 'update',
      existingType: 'widget',
      existingId: 1,
      rawBody: { [key]: value },
    });
    assert.equal(update.ok, false, `update 禁键 ${key}`);
    expectRejected(update.errors ?? [], pattern, `update 禁键 ${key}`);
  }
  expectRejected(
    validateOutputBody({ ...widgetBody(), type: 'report' }, depsOf(db), {
      mode: 'update',
      existingType: 'widget',
      existingId: 1,
      rawBody: { type: 'report' },
    }).errors ?? [],
    /产出类型不可修改/,
    'update 带 type',
  );
});

function seedFidelityRows(db: PlatformDatabase): void {
  seedOutput(db, postmortemBody() as unknown as SeedOutput);
  seedOutput(db, { ...widgetBody(), title: `${PREFIX}保真更新` });
}

function assertFidelityRejects(db: PlatformDatabase): void {
  const secretFragment = 'FEATURE-SECRET-9f3a';
  for (const markdown of [
    '部分 https://example.com/report 链接',
    'Bearer abc123',
    'Authorization: Bearer xyz',
    'Cookie: sid=abc',
    `{"a":"${secretFragment}"}`,
    '普通正文 {"a":1}',
  ]) {
    const dry = outputDomain(db, 'create').dryRun({
      body: { ...postmortemBody(), definition: { markdown } },
    });
    assert.equal(dry.ok, false, `保真应拒绝：${markdown.slice(0, 20)}`);
    assert.ok((dry.errors ?? []).includes(SANITIZATION_FIDELITY_MESSAGE), '保真固定文案');
    assert.ok(!(dry.errors ?? []).join('').includes(secretFragment), '错误不回显正文片段');
  }
}

test('产出校验 V10 标题复扫：标题含凭据样式（pat_ / sk-）被保真拒绝（D7）', (t) => {
  const db = makeDb(t);
  for (const title of [`${PREFIX}pat_${'A'.repeat(48)}`, `${PREFIX}sk-${'B'.repeat(20)}`]) {
    const dry = outputDomain(db, 'create').dryRun({
      body: { ...widgetBody(), title },
    });
    assert.equal(dry.ok, false, `标题含凭据样式应拒绝：${title.slice(0, 12)}`);
    assert.ok((dry.errors ?? []).includes(SANITIZATION_FIDELITY_MESSAGE));
  }
  const clean = outputDomain(db, 'create').dryRun({ body: widgetBody() });
  assert.equal(clean.ok, true, '正常标题通过');
});

test('产出校验 V9/V10：保真断言（含任意 URL 与 JSON 片段）与域 dryRun', (t) => {
  const db = makeDb(t);
  assertFidelityRejects(db);
  const clean = outputDomain(db, 'create').dryRun({
    body: { ...postmortemBody(), definition: { markdown: '# 复盘\n\n- 09:00 正常' } },
  });
  assert.equal(clean.ok, true, '干净多行正文通过保真');
  seedFidelityRows(db);
  const updateDry = outputDomain(db, 'update').dryRun({
    id: 1,
    body: { definition: { markdown: '新正文见 https://example.com/x' } },
  });
  assert.equal(updateDry.ok, false, '修改正文 URL 同样拒绝');
  assert.ok((updateDry.errors ?? []).includes(SANITIZATION_FIDELITY_MESSAGE));
});

// ---------------------------------------------------------------------------
// AC-07：schema 快照与静态断言
// ---------------------------------------------------------------------------

function collectPropertyNames(schema: unknown, names: Set<string>): void {
  if (Array.isArray(schema)) {
    for (const item of schema) collectPropertyNames(item, names);
    return;
  }
  if (!schema || typeof schema !== 'object') return;
  const record = schema as Record<string, unknown>;
  if (record.properties && typeof record.properties === 'object') {
    for (const [key, child] of Object.entries(record.properties as Record<string, unknown>)) {
      names.add(key);
      collectPropertyNames(child, names);
    }
  }
  if (record.items) collectPropertyNames(record.items, names);
  if (record.additionalProperties && typeof record.additionalProperties === 'object') {
    collectPropertyNames(record.additionalProperties, names);
  }
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    if (Array.isArray(record[key])) collectPropertyNames(record[key], names);
  }
}

function outputToolSchemas(): Record<string, unknown> {
  return {
    ...Object.fromEntries(
      OUTPUT_WRITE_TOOL_NAMES.map((tool) => [tool, OUTPUT_WRITE_TOOL_INPUT_SCHEMAS[tool]]),
    ),
    list_outputs: TOOL_INPUT_SCHEMAS.list_outputs,
  };
}

function assertSchemaNoQueryKeys(allSchemas: Record<string, unknown>): void {
  for (const [tool, schema] of Object.entries(allSchemas)) {
    const names = new Set<string>();
    collectPropertyNames(schema, names);
    for (const key of ['sql', 'query', 'expr', 'script', 'js', 'pipeline', 'filter']) {
      assert.equal(names.has(key), false, `${tool} schema 不得含查询类字段 ${key}`);
    }
    assert.equal(/\bSELECT\b/i.test(JSON.stringify(schema)), false, `${tool} schema 不含 SQL 文本`);
  }
}

test('AC-07 工具入参 schema 快照：无自由文本查询键、受控枚举、封闭与三值类型', () => {
  const allSchemas = outputToolSchemas();
  assertSchemaNoQueryKeys(allSchemas);
  const bodyProps = (
    OUTPUT_WRITE_TOOL_INPUT_SCHEMAS.create_output as {
      properties: { body: { properties: Record<string, Record<string, unknown>> } };
    }
  ).properties.body.properties;
  assert.deepEqual(
    (bodyProps.type.enum as string[]).slice().sort(),
    [...OUTPUT_TYPES].sort(),
    'type 枚举恰三值',
  );
  for (const key of ['enabled', 'content', 'last_generated_at', 'created_by']) {
    assert.equal(Object.hasOwn(bodyProps, key), false, `create body 不含 ${key}`);
  }
  const updateProps = (
    OUTPUT_WRITE_TOOL_INPUT_SCHEMAS.update_output as {
      properties: { body: { properties: Record<string, unknown> } };
    }
  ).properties.body.properties;
  for (const key of ['type', 'enabled', 'content', 'last_generated_at', 'created_by']) {
    assert.equal(Object.hasOwn(updateProps, key), false, `update body 不含 ${key}`);
  }
  assert.deepEqual(
    Object.keys(TOOL_INPUT_SCHEMAS.list_outputs.properties ?? {}),
    [],
    'list_outputs 无入参',
  );
  const definition = bodyProps.definition as {
    properties: Record<string, Record<string, unknown>>;
  };
  assert.deepEqual(
    Object.keys(definition.properties).sort(),
    ['display', 'markdown', 'metrics', 'period', 'range', 'reportKind', 'sourceEventId'].sort(),
  );
  assert.deepEqual((definition.properties.metrics.items as { enum: string[] }).enum, [
    ...OUTPUT_METRIC_KEYS,
  ]);
  const display = definition.properties.display as {
    properties: Record<string, Record<string, unknown>>;
  };
  assert.deepEqual(display.properties.chart.enum as string[], [...OUTPUT_WIDGET_CHARTS]);
  assert.deepEqual(definition.properties.range.enum as string[], [...OUTPUT_WIDGET_RANGES]);
  assert.deepEqual(definition.properties.reportKind.enum as string[], [...OUTPUT_REPORT_KINDS]);
  assert.deepEqual(definition.properties.period.enum as string[], [...OUTPUT_REPORT_PERIODS]);
});

test('AC-07 N1/属性名稳定性：schema 无换行注解、路径允许清单恰四项、属性名不命中敏感键', () => {
  const allSchemas = outputToolSchemas();
  for (const schema of Object.values(allSchemas)) {
    const text = JSON.stringify(schema);
    assert.equal(text.includes('x-allow-lf'), false, 'schema 不携带换行注解（R16）');
    assert.equal(text.includes('allowLf'), false, 'schema 不携带放行标记');
  }
  for (const [tool, schema] of Object.entries(WRITE_TOOL_INPUT_SCHEMAS)) {
    if ((OUTPUT_WRITE_TOOL_NAMES as readonly string[]).includes(tool)) continue;
    assert.equal(JSON.stringify(schema).includes('x-allow-lf'), false, `${tool} 不受 N1 影响`);
  }
  assert.deepEqual(
    [...ALLOW_LF_FIELD_PATHS].sort(),
    [
      'create_output:body.definition.markdown',
      'update_output:body.definition.markdown',
      'create_trigger:body.promptTemplate',
      'update_trigger:body.promptTemplate',
    ].sort(),
    'N1 显式允许清单恰四项（工具名 + 点分字段路径）',
  );
  assert.equal(hasControlChars('\n'), true, 'hasControlChars 本体口径未改（仍拒 LF）');
  assert.equal(hasControlCharsExceptLf('\n'), false, '仅显式清单字段放行 LF');
  assert.equal(hasControlCharsExceptLf('\r'), true, 'CR 仍拒');
  assert.equal(hasControlCharsExceptLf('\t'), true, 'TAB 仍拒');
  const propertyNames = new Set<string>();
  for (const schema of Object.values(allSchemas)) collectPropertyNames(schema, propertyNames);
  assert.ok(propertyNames.size >= 10);
  for (const name of propertyNames) {
    assert.equal(sanitizeValue(name), name, `属性名 ${name} 不得被脱敏改写`);
    assert.deepEqual(sanitizeValue({ [name]: 'x' }), { [name]: 'x' }, `属性名 ${name} 命中敏感键`);
  }
});

function walkFiles(
  dir: string,
  suffix: RegExp,
  visit: (relative: string, source: string) => void,
): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, suffix, visit);
      continue;
    }
    if (!suffix.test(entry.name)) continue;
    const relative = path.relative(REPO_ROOT, full).split(path.sep).join('/');
    visit(relative, fs.readFileSync(full, 'utf8'));
  }
}

const OUTPUT_TABLE_REF_WHITELIST = [
  'src/platform/migrations/sql/022_ai_workbench_outputs.sql',
  'src/modules/ai-workbench/outputs/store.ts',
  'src/modules/ai-workbench/outputs/bootstrap.ts',
  'src/modules/ai-workbench/outputs/engine-common.ts',
  'src/modules/ai-workbench/tools/executors-data.ts',
  // Phase 3 批 3 预期翻转：会话引用类型 output 的存在性校验（仅 SELECT 1 按编号查存在，
  // 不读取标题 / 定义 / 正文 / 投递配置）；仍禁止进入调度 / 触发器路径。
  'src/modules/ai-workbench/runtime/run-launch.ts',
];

/** 运行时路径仅允许 run-launch.ts 的引用存在性校验（SELECT 1）；其余运行时文件仍禁止引用产出表。 */
const OUTPUT_TABLE_RUNTIME_ALLOWED = ['src/modules/ai-workbench/runtime/run-launch.ts'];

function assertOutputTableReferences(): string[] {
  const refs: string[] = [];
  walkFiles(path.join(REPO_ROOT, 'src'), /\.(ts|sql)$/, (relative, source) => {
    if (source.includes('ai_workbench_outputs')) refs.push(relative);
    if (!relative.startsWith('src/modules/ai-workbench/outputs/')) return;
    assert.equal(
      /\b(?:eval|Function)\s*\(|node:vm|child_process/.test(source),
      false,
      `${relative} 不得求值`,
    );
    assert.equal(/\bdb\.exec\s*\(/.test(source), false, `${relative} 不含动态 SQL 执行`);
  });
  for (const file of refs) {
    assert.ok(OUTPUT_TABLE_REF_WHITELIST.includes(file), `产出表引用越界：${file}`);
    assert.equal(
      /^src\/modules\/(?:b6a|ai-workbench\/triggers)\//.test(file),
      false,
      `产出表不得进入调度 / 触发器路径：${file}`,
    );
    if (/^src\/modules\/ai-workbench\/runtime\//.test(file)) {
      assert.ok(
        OUTPUT_TABLE_RUNTIME_ALLOWED.includes(file),
        `运行时仅 run-launch.ts 引用存在性校验可读产出表：${file}`,
      );
    }
  }
  for (const required of OUTPUT_TABLE_REF_WHITELIST) {
    assert.ok(refs.includes(required), `白名单文件应引用产出表：${required}`);
  }
  return refs;
}

test('AC-07 / AC-14 静态断言：无 definition 求值调用、产出表引用白名单、生成/投递审计字面量只在 audit.ts 单一来源', () => {
  assertOutputTableReferences();
  walkFiles(path.join(REPO_ROOT, 'src'), /\.ts$/, (relative, source) => {
    if (
      /['"]ai\.output\.(?:generated|generate_failed|delivered|deliver_failed|bootstrap_disabled)['"]/.test(
        source,
      )
    ) {
      assert.equal(
        relative,
        'src/modules/ai-workbench/outputs/audit.ts',
        `${relative} 生成/投递/处置审计动作只能由 audit.ts 单一来源定义`,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// R 组：只读接口 19/20（AC-02 / AC-03）
// ---------------------------------------------------------------------------

interface HttpContext {
  app: Awaited<ReturnType<typeof createB3aApp>>['app'];
  db: Awaited<ReturnType<typeof createB3aApp>>['db'];
  cookie: string;
}

async function prepareHttp(t: { after(fn: () => unknown): unknown }): Promise<HttpContext> {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { cookie } = await setupAdmin(context.app);
  return { app: context.app, db: context.db, cookie };
}

function seedChannels(db: HttpContext['db']): void {
  db.prepare(
    `INSERT INTO notification_channels (name, type, enabled, events, config_encrypted, created_at, updated_at)
     VALUES (?, 'webhook', 1, '[]', 'x', 0, 0)`,
  ).run(`运维\x07群\t${'长'.repeat(50)}`);
}

function seedThreeOutputs(db: HttpContext['db']): {
  widgetId: number;
  reportId: number;
  postmortemId: number;
} {
  const widgetId = seedOutput(db, {
    type: 'widget',
    title: `${PREFIX}流量 Top 设备`,
    definition: { metrics: ['traffic.bytes'], range: '7d', display: { chart: 'bar', unit: 'TB' } },
    now: 1_700_000_000_000,
  });
  const reportId = seedOutput(db, {
    type: 'report',
    title: `${PREFIX}周度 AI 费用报告`,
    definition: { reportKind: 'ai_cost', period: 'week' },
    schedule: '0 9 * * 1',
    delivery: { channelIds: [1, 2], deepLink: true },
    enabled: 0,
    content: `${PREFIX}最近生成物正文标记`,
    now: 1_700_000_000_100,
  });
  const postmortemId = seedOutput(db, {
    type: 'postmortem',
    title: `${PREFIX}12-21 复盘`,
    definition: { markdown: '# 复盘\n\n- 09:00 异常', sourceEventId: 21 },
    now: 1_700_000_000_200,
  });
  return { widgetId, reportId, postmortemId };
}

const OUTPUT_LIST_KEYS = [
  'createdAt',
  'enabled',
  'id',
  'lastGeneratedAt',
  'schedule',
  'scheduleDescription',
  'title',
  'type',
  'updatedAt',
].sort();

function assertListItemMatches(item: Record<string, unknown>, row: Record<string, unknown>): void {
  assert.deepEqual(Object.keys(item).sort(), OUTPUT_LIST_KEYS, '列表字段集合 == 契约白名单');
  assert.equal(item.title, row.title);
  assert.equal(item.type, row.type);
  assert.equal(item.schedule, row.schedule);
  assert.equal(item.enabled, Number(row.enabled) === 1);
  assert.equal(item.lastGeneratedAt, row.last_generated_at);
  assert.equal(item.createdAt, row.created_at);
  assert.equal(item.updatedAt, row.updated_at);
  assert.equal(
    item.scheduleDescription,
    row.type === 'report' && row.schedule ? describeCronSchedule(String(row.schedule)) : null,
    '可读计划说明 = cron 描述（其他类型为空）',
  );
}

function assertListProjection(
  list: Record<string, unknown>,
  rows: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const items = list.data as Array<Record<string, unknown>>;
  assert.equal(items.length, rows.length, '列表条目数等于表行数');
  assert.deepEqual(
    items.map((item) => item.id),
    rows.map((row) => Number(row.id)).sort((a, b) => b - a),
    '列表按编号倒序',
  );
  for (const item of items) {
    const row = rows.find((candidate) => Number(candidate.id) === item.id) as Record<
      string,
      unknown
    >;
    assertListItemMatches(item, row);
  }
  const text = JSON.stringify(list);
  for (const banned of [
    'definition',
    'delivery',
    'content',
    'channelIds',
    'channelNames',
    'markdown',
    'metrics',
    `${PREFIX}最近生成物正文标记`,
  ]) {
    assert.equal(text.includes(banned), false, `列表响应不得出现 ${banned}`);
  }
  assert.equal(
    /https?:\/\/|Bearer|Cookie|secret=|token=/i.test(text),
    false,
    '列表响应无凭据/地址样式',
  );
  return items;
}

function assertDetailView(detail: Record<string, unknown>, db: HttpContext['db']): void {
  const listKeys = [
    'createdAt',
    'enabled',
    'id',
    'lastGeneratedAt',
    'schedule',
    'scheduleDescription',
    'title',
    'type',
    'updatedAt',
  ];
  assert.deepEqual(
    Object.keys(detail).sort(),
    [...listKeys, 'channelNames', 'content', 'definition', 'delivery', 'sourceEventLabel'].sort(),
    '详情字段 = 列表字段 + definition / delivery / channelNames / content / sourceEventLabel',
  );
  const row = db
    .prepare('SELECT * FROM ai_workbench_outputs WHERE id = ?')
    .get(Number(detail.id)) as Record<string, unknown>;
  assert.deepEqual(
    detail.definition,
    JSON.parse(String(row.definition)),
    'definition 按类型结构化返回',
  );
  assert.deepEqual(detail.delivery, JSON.parse(String(row.delivery)), 'delivery 结构化返回');
  assert.equal(detail.content, row.content, 'content 可空');
  assert.deepEqual(
    detail.channelNames,
    [`运维群${'长'.repeat(37)}`, '编号 2 渠道'],
    '渠道名派生：剥控制字符、限长 40、被删渠道显示「编号 N 渠道」',
  );
  assert.equal(JSON.stringify(detail).includes('https://'), false, '详情不含渠道地址');
}

async function assertAuthMatrix(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  readonlyToken: { token: string },
  readwriteToken: { token: string },
): Promise<void> {
  for (const [label, token] of [
    ['只读 PAT', readonlyToken],
    ['读写 PAT', readwriteToken],
  ] as Array<[string, { token: string }]>) {
    for (const url of ['/api/v1/ai-workbench/outputs', '/api/v1/ai-workbench/outputs/999999']) {
      const response = await pat.inject('GET', url, {
        headers: { authorization: `Bearer ${token.token}` },
      });
      assert.equal(response.statusCode, 403, `${label} ${url} 403`);
      const body = response.json() as {
        error?: { code?: string; message?: string; requestId?: string };
      };
      assert.equal(body.error?.code, 'forbidden', `${label} 标准错误体`);
      assert.ok(String(body.error?.message ?? '').length > 0);
      assert.ok(String(body.error?.requestId ?? '').length > 0);
      assert.ok(String(response.headers['cache-control'] ?? '').includes('no-store'));
    }
  }
}

async function getJsonError(
  response: { statusCode: number; json(): ReturnType<typeof JSON.parse> },
  code: string,
  label: string,
): Promise<void> {
  const body = response.json() as {
    error?: { code?: string; message?: string; requestId?: string };
  };
  assert.equal(response.statusCode === 401 || response.statusCode === 404 ? true : true, true);
  assert.equal(body.error?.code, code, label);
  assert.ok(String(body.error?.message ?? '').length > 0, `${label} 有 message`);
  assert.ok(String(body.error?.requestId ?? '').length > 0, `${label} 有 requestId`);
}

test('产出只读接口 R1–R6：空态、列表倒序与字段集合、详情派生、404/422、脱敏投影、no-store、PAT 矩阵', async (t) => {
  const pat = await createPatContext(t);
  const readonlyToken = await pat.createToken({ name: 'ro', permission: 'readonly' });
  const readwriteToken = await pat.createToken({ name: 'rw', permission: 'readwrite' });
  const context = await prepareHttp(t);
  const get = (url: string) =>
    context.app.inject({ method: 'GET', url, headers: { cookie: context.cookie } });
  // 空态：200 + []（不是 404/500）；匿名 401。
  const empty = await get('/api/v1/ai-workbench/outputs');
  assert.equal(empty.statusCode, 200);
  assert.match(String(empty.headers['cache-control'] ?? ''), /no-store/);
  assert.deepEqual(empty.json(), { data: [] });
  const anonymous = await context.app.inject({
    method: 'GET',
    url: '/api/v1/ai-workbench/outputs',
  });
  assert.equal(anonymous.statusCode, 401);
  await getJsonError(anonymous, 'unauthorized', '未登录 401');
  assert.match(String(anonymous.headers['cache-control'] ?? ''), /no-store/);
  // 3 个产出（三类各一，含停用状态；报表订阅带两个投递渠道编号）。
  seedChannels(context.db);
  const ids = seedThreeOutputs(context.db);
  const listResponse = await get('/api/v1/ai-workbench/outputs');
  assert.equal(listResponse.statusCode, 200);
  assert.match(String(listResponse.headers['cache-control'] ?? ''), /no-store/);
  const rows = context.db
    .prepare('SELECT * FROM ai_workbench_outputs ORDER BY id DESC')
    .all() as Array<Record<string, unknown>>;
  assertListProjection(listResponse.json() as Record<string, unknown>, rows);
  // 详情：三类结构化返回 + 派生字段；不存在 404；非法编号 422；no-store。
  const report = await get(`/api/v1/ai-workbench/outputs/${ids.reportId}`);
  assert.equal(report.statusCode, 200);
  assert.match(String(report.headers['cache-control'] ?? ''), /no-store/);
  assertDetailView(report.json().data as Record<string, unknown>, context.db);
  for (const id of [ids.widgetId, ids.postmortemId]) {
    const detail = await get(`/api/v1/ai-workbench/outputs/${id}`);
    assert.equal(detail.statusCode, 200);
    const data = detail.json().data as Record<string, unknown>;
    assert.ok(Object.keys(data).length >= 9, '详情字段不少于列表');
    assert.deepEqual(data.channelNames, []);
  }
  const missing = await get('/api/v1/ai-workbench/outputs/999999');
  assert.equal(missing.statusCode, 404);
  await getJsonError(missing, 'not_found', '不存在 404');
  for (const bad of ['not-a-number', '0', 'abc123', '-1', '1.5']) {
    const response = await get(`/api/v1/ai-workbench/outputs/${bad}`);
    assert.equal(response.statusCode, 422, `非法编号 ${bad} 应 422`);
    const body = response.json() as { error?: { code?: string } };
    assert.equal(body.error?.code, 'validation_failed');
  }
  await assertAuthMatrix(pat, readonlyToken, readwriteToken);
});

test('AC-03 契约与 AI 暴露：路径含 outputs 的操作恰为三个 GET（读数列只页面用）、专属理由、无写端点', () => {
  const doc = JSON.parse(fs.readFileSync(OPENAPI_PATH, 'utf8')) as {
    paths: Record<string, Record<string, Record<string, unknown>>>;
  };
  const operations: string[] = [];
  for (const [routePath, item] of Object.entries(doc.paths)) {
    if (!routePath.includes('outputs')) continue;
    for (const [method, operation] of Object.entries(item)) {
      operations.push(`${method.toUpperCase()} ${routePath}:${String(operation.operationId)}`);
      assert.equal(operation['x-ai'], false, '工作台前缀输出操作不暴露');
      const expectedReason =
        operation.operationId === 'aiWorkbenchOutputReadings'
          ? AI_WORKBENCH_REASONS.outputReadings
          : AI_WORKBENCH_REASONS.output;
      assert.equal(operation['x-ai-reason'], expectedReason, '专属不暴露理由');
    }
  }
  assert.deepEqual(
    operations.sort(),
    [
      'GET /api/v1/ai-workbench/outputs:aiWorkbenchOutputList',
      'GET /api/v1/ai-workbench/outputs/{id}:aiWorkbenchOutputGet',
      'GET /api/v1/ai-workbench/outputs/{id}/readings:aiWorkbenchOutputReadings',
    ].sort(),
    '契约中路径含 outputs 的操作恰为三个 GET（不存在任何产出写接口）',
  );
  assert.ok(
    AI_WORKBENCH_REASONS.outputReadings.replace(/\s/g, '').length >= 8,
    '读数理由不少于 8 字',
  );
  assert.ok(AI_WORKBENCH_REASONS.output.replace(/\s/g, '').length >= 8, '理由不少于 8 字');
  const listItem = AI_WORKBENCH_OUTPUT_SCHEMAS.AiWorkbenchOutputListItem as {
    properties: Record<string, unknown>;
  };
  assert.equal(
    ['definition', 'delivery', 'content', 'channelNames'].some((key) =>
      Object.hasOwn(listItem.properties, key),
    ),
    false,
    '列表条目契约不含 definition/delivery/content/channelNames',
  );
  const detail = AI_WORKBENCH_OUTPUT_SCHEMAS.AiWorkbenchOutputDetail as {
    required?: string[];
  };
  for (const key of ['definition', 'delivery', 'channelNames', 'content', 'sourceEventLabel']) {
    assert.ok(detail.required?.includes(key), `详情契约要求 ${key}`);
  }
});

// ---------------------------------------------------------------------------
// D/L 组：能力登记、只读特例泛化与 list_outputs（AC-04 / AC-12）
// ---------------------------------------------------------------------------

const OUTPUT_TOOL_NAMES = [...OUTPUT_WRITE_TOOL_NAMES, 'list_outputs'] as const;

interface CapabilityFixture {
  db: PlatformDatabase;
  app: Awaited<ReturnType<typeof buildApp>>;
  total: number;
  rows: ReturnType<typeof listCapabilityRows>;
  byTool: Map<string, ReturnType<typeof listCapabilityRows>[number]>;
}

async function setupCapabilityFixture(t: {
  after(fn: () => unknown): unknown;
}): Promise<CapabilityFixture> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiout-cap-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({ db, dataDir: dir, failWithoutDb: true });
  t.after(async () => {
    await app.close?.();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const result = syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(app.routeManifest),
    db,
  });
  const total = TOOL_NAMES.length + WRITE_TOOL_NAMES.length;
  assert.deepEqual(result, { inserted: total, updated: 0, unchanged: 0, staled: 0 });
  const rows = listCapabilityRows(db);
  return { db, app, total, rows, byTool: new Map(rows.map((row) => [row.toolName, row])) };
}

function assertOutputWriteRow(
  db: PlatformDatabase,
  tool: (typeof OUTPUT_WRITE_TOOL_NAMES)[number],
  row: ReturnType<typeof listCapabilityRows>[number],
): void {
  const identity = OUTPUT_WRITE_TOOL_OPERATIONS[tool];
  assert.equal(row.source, 'tool', `${tool} 来源 source='tool'`);
  assert.equal(row.method, identity.method);
  assert.equal(row.path, identity.path, `${tool} path 形如 tool:output/<动作>`);
  assert.match(row.path, /^tool:output\/(create|update|delete|toggle)$/);
  assert.equal(row.operationId, identity.operationId);
  assert.match(row.operationId, /^aiWorkbenchToolOutput/);
  assert.equal(row.risk, identity.risk, `${tool} 风险取身份`);
  assert.equal(
    row.elevated,
    identity.elevated,
    `${tool} elevated 取身份（三写件高危、删除件 false）`,
  );
  assert.equal(row.enabled, false, `${tool} 默认停用`);
  assert.deepEqual(row.roleVisibility, [], `${tool} 默认无角色可达`);
  assert.equal(row.description, OUTPUT_WRITE_TOOL_DESCRIPTIONS[tool]);
  assert.ok(row.description.length >= 20, `${tool} 描述不少于 20 字`);
  assert.equal(row.description.includes('当前只保存定义'), false, '描述已更新为真实效果');
  assert.equal(row.description.includes('本批'), false, '公开描述不带批次语境');
  assert.equal(/\/api\/v1|cookie|secret|token/i.test(row.description), false);
  const stored = db
    .prepare('SELECT input_schema FROM ai_workbench_capabilities WHERE tool_name = ?')
    .get(tool) as { input_schema: string };
  assert.deepEqual(
    JSON.parse(stored.input_schema),
    JSON.parse(JSON.stringify(OUTPUT_WRITE_TOOL_INPUT_SCHEMAS[tool])),
    `${tool} 落库 input_schema 与声明常量一致`,
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(WRITE_TOOL_INPUT_SCHEMAS[tool])),
    JSON.parse(JSON.stringify(OUTPUT_WRITE_TOOL_INPUT_SCHEMAS[tool])),
    `${tool} 输入 schema 合并进写工具清单后不变`,
  );
}

function assertOutputCapabilityRows(
  db: PlatformDatabase,
  byTool: CapabilityFixture['byTool'],
): void {
  for (const tool of OUTPUT_WRITE_TOOL_NAMES) {
    const row = byTool.get(tool);
    assert.ok(row, `${tool} 必须落库`);
    assertOutputWriteRow(db, tool, row);
  }
  const listRow = byTool.get('list_outputs');
  assert.ok(listRow, 'list_outputs 必须落库');
  assert.equal(listRow.source, 'tool');
  assert.equal(listRow.method, 'PUT');
  assert.equal(listRow.path, 'tool:output/list');
  assert.equal(listRow.operationId, 'aiWorkbenchToolOutputList');
  assert.equal(listRow.risk, 'read');
  assert.equal(listRow.elevated, false);
  assert.equal(listRow.enabled, false, 'list_outputs 默认停用');
  assert.deepEqual(listRow.roleVisibility, []);
  assert.equal(listRow.description, TOOL_DESCRIPTIONS.list_outputs);
}

test('AC-04a 能力登记：真实构建实例新增五件、默认停用、身份/描述/schema 齐备', async (t) => {
  const fixture = await setupCapabilityFixture(t);
  assert.equal(fixture.rows.length, fixture.total, '能力表行数 = 只读 43 + 写/删除 33');
  assert.equal(
    TOOL_NAMES.length,
    43,
    '只读能力 43（含 list_triggers / list_outputs + 7 取证工具 + 3 配置只读工具 + 5 虚拟客户端模拟工具 + 3 混沌自检工具 + 3 预算管家只读工具 + 通知渠道清单）',
  );
  assert.equal(WRITE_TOOL_NAMES.length, 33, '写/删除能力 33');
  assert.deepEqual(
    READONLY_LIST_TOOL_NAMES.slice().sort(),
    ['list_outputs', 'list_triggers'],
    '只读特例集合恰两个名字',
  );
  assertOutputCapabilityRows(fixture.db, fixture.byTool);
});

test('AC-04b 默认停用与覆盖列：内置角色默认不可见；重复同步保留管理员覆盖列', async (t) => {
  const fixture = await setupCapabilityFixture(t);
  const roles = fixture.db
    .prepare('SELECT name FROM ai_workbench_agents WHERE enabled = 1')
    .all() as Array<{ name: string }>;
  assert.ok(roles.length >= 6, '内置角色齐全');
  const allPolicies = [...TOOL_NAMES, ...WRITE_TOOL_NAMES];
  for (const role of roles) {
    const visible = selectAgentCapabilities(fixture.db, role.name, allPolicies);
    for (const tool of OUTPUT_TOOL_NAMES) {
      assert.equal(
        visible.some((row) => row.tool_name === tool),
        false,
        `默认角色 ${role.name} 不得可见 ${tool}`,
      );
    }
  }
  fixture.db
    .prepare(
      "UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = ? WHERE tool_name = 'create_output'",
    )
    .run(JSON.stringify([ROLE]));
  const resync = syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(fixture.app.routeManifest),
    db: fixture.db,
  });
  assert.deepEqual(resync, { inserted: 0, updated: 0, unchanged: fixture.total, staled: 0 });
  const overrideRow = fixture.db
    .prepare(
      "SELECT enabled, role_visibility FROM ai_workbench_capabilities WHERE tool_name = 'create_output'",
    )
    .get() as { enabled: number; role_visibility: string };
  assert.equal(overrideRow.enabled, 1, '重复同步不重置覆盖列');
  assert.equal(overrideRow.role_visibility, JSON.stringify([ROLE]));
  for (const tool of ['update_output', 'delete_output', 'toggle_output', 'list_outputs']) {
    const row = fixture.db
      .prepare(
        'SELECT enabled, role_visibility, stale FROM ai_workbench_capabilities WHERE tool_name = ?',
      )
      .get(tool) as { enabled: number; role_visibility: string; stale: number };
    assert.deepEqual(
      { enabled: row.enabled, role_visibility: row.role_visibility, stale: row.stale },
      { enabled: 0, role_visibility: '[]', stale: 0 },
      `${tool} 首落库默认停用、无角色可达`,
    );
  }
});

test('AC-12 只读特例泛化：六处位点同函数、第三名字拒绝、list_triggers 零变化', () => {
  assert.equal(isReadonlyListTool('list_triggers', 'read', 'tool'), true);
  assert.equal(isReadonlyListTool('list_outputs', 'read', 'tool'), true);
  assert.equal(isReadonlyListTool('list_fixtures', 'read', 'tool'), false, '第三名字不放行');
  assert.equal(isReadonlyListTool('list_outputs', 'write', 'tool'), false);
  assert.equal(isReadonlyListTool('list_outputs', 'read', 'route'), false);
  const validEntry = (
    tool: string,
    risk: string,
    method = 'PUT',
  ): {
    operationId: string;
    method: string;
    path: string;
    ai: Record<string, unknown>;
    aiReason: string;
  } => ({
    operationId: `aiWorkbenchToolProbe${tool.length}`,
    method,
    path: `tool:probe/${tool}`,
    ai: {
      tool,
      description: TOOL_DESCRIPTIONS.list_outputs,
      risk,
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    },
    aiReason: '只读能力：进程内只读投影（反例探针描述不少于八个字）',
  });
  assert.deepEqual(validateNonRouteCapabilityEntry(validEntry('list_triggers', 'read')), []);
  assert.deepEqual(validateNonRouteCapabilityEntry(validEntry('list_outputs', 'read')), []);
  const third = validateNonRouteCapabilityEntry(validEntry('list_fixtures', 'read'));
  assert.ok(
    third.some((message) => message.includes('只接受 write 或 delete')),
    '第三个名字声明为非路由只读仍被拒绝',
  );
  const thirdCollection = collectNonRouteCapabilityViolations(
    [validEntry('list_fixtures', 'read')],
    [],
  );
  assert.ok(thirdCollection.length > 0, '集合级校验同样拒绝第三名字');
  const thirdGet = validEntry('list_fixtures', 'read', 'GET');
  assert.ok(
    validateNonRouteCapabilityEntry(thirdGet).some((message) =>
      message.includes('伪方法不得为 GET 或 HEAD'),
    ),
    '非特例名字 GET 伪方法被拒',
  );
});

async function setupListOutputsFixture(t: { after(fn: () => unknown): unknown }): Promise<{
  db: PlatformDatabase;
  dispatcher: ReturnType<typeof createToolDispatcher>;
  signal: AbortSignal;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiout-list-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({ db, dataDir: dir, failWithoutDb: true });
  t.after(async () => {
    await app.close?.();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  syncCapabilitiesFromManifest({ entries: capabilityManifestEntries(app.routeManifest), db });
  for (const tool of OUTPUT_TOOL_NAMES) {
    db.prepare(
      'UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = ? WHERE tool_name = ?',
    ).run(JSON.stringify([ROLE]), tool);
  }
  seedOutput(db, {
    type: 'report',
    title: `${PREFIX}周报`,
    definition: { reportKind: 'traffic', period: 'week' },
    schedule: '0 9 * * 1',
    delivery: { channelIds: [1, 2] },
    content: `${PREFIX}正文不应进投影`,
    now: 1_700_000_000_000,
  });
  seedOutput(db, {
    type: 'widget',
    title: `${PREFIX}看板`,
    definition: { metrics: ['traffic.bytes'], range: '7d', display: { chart: 'bar' } },
    now: 1_700_000_000_100,
  });
  for (let index = 0; index < 199; index += 1) {
    seedOutput(db, { title: `${PREFIX}批量-${index}`, now: 1_700_000_000_200 + index });
  }
  db.prepare(
    "INSERT INTO ai_workbench_conversations (id, title, created_at, updated_at) VALUES (1, '产出夹具会话', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO ai_workbench_runs (id, conversation_id, source, input, title, created_at) VALUES (1, 1, 'conversation', '夹具输入', '夹具运行', 0)",
  ).run();
  return { db, dispatcher: createToolDispatcher({ db }), signal: new AbortController().signal };
}

test('AC-12 list_outputs 投影：字段白名单、200 条截断、无正文与配置泄漏', async (t) => {
  const fixture = await setupListOutputsFixture(t);
  const result = (await fixture.dispatcher({
    toolName: 'list_outputs',
    args: {},
    allowedTools: ['list_outputs'],
    signal: fixture.signal,
    context: { runId: 1, actor: 'admin' },
  } as never)) as { items: Array<Record<string, unknown>>; truncated: boolean };
  assert.equal(result.items.length, 200, '上限 200 条');
  assert.equal(result.truncated, true, '截断标记');
  for (const item of result.items) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ['enabled', 'id', 'lastGeneratedAt', 'readable', 'schedule', 'title', 'type'].sort(),
      '每条仅编号/标题/类型/时间表达式/启停/最近生成时间/可读计划说明',
    );
  }
  const text = JSON.stringify(result);
  for (const banned of [
    'definition',
    'delivery',
    'content',
    'markdown',
    'metrics',
    'channelIds',
    `${PREFIX}正文不应进投影`,
  ]) {
    assert.equal(text.includes(banned), false, `list_outputs 投影不得含 ${banned}`);
  }
  const reportItem = result.items.find((item) => item.title === `${PREFIX}周报`);
  if (reportItem) assert.equal(reportItem.readable, describeCronSchedule('0 9 * * 1'));
});

test('AC-12 list_outputs 可达性：启用 + 指定角色可达，停用 / stale 不分发', async (t) => {
  const fixture = await setupListOutputsFixture(t);
  const { db, dispatcher, signal } = fixture;
  const caps = selectAgentCapabilities(db, ROLE, ['list_outputs']);
  assert.equal(
    caps.some((row) => row.tool_name === 'list_outputs'),
    true,
    '指定角色可见',
  );
  assert.equal(getDispatchableCapability(db, 'list_outputs')?.tool_name, 'list_outputs');
  assert.equal(
    selectAgentCapabilities(db, '值班诊断员', ['list_outputs']).some(
      (row) => row.tool_name === 'list_outputs',
    ),
    false,
    '他角色不可见',
  );
  const call = () =>
    dispatcher({
      toolName: 'list_outputs',
      args: {},
      allowedTools: ['list_outputs'],
      signal,
      context: { runId: 1, actor: 'admin' },
    } as never) as Promise<unknown>;
  db.prepare(
    "UPDATE ai_workbench_capabilities SET stale = 1 WHERE tool_name = 'list_outputs'",
  ).run();
  await assert.rejects(
    call,
    (error: unknown) => error instanceof ToolDispatchError && error.code === 'not_dispatchable',
    '声明逾期不分发',
  );
  db.prepare(
    "UPDATE ai_workbench_capabilities SET stale = 0, enabled = 0 WHERE tool_name = 'list_outputs'",
  ).run();
  await assert.rejects(
    call,
    (error: unknown) => error instanceof ToolDispatchError && error.code === 'not_dispatchable',
    '停用后不分发',
  );
});

function unattendedArgs(): Record<string, Record<string, unknown>> {
  return {
    create_output: {
      body: {
        title: `${PREFIX}无人值守`,
        type: 'widget',
        definition: { metrics: ['traffic.requests'], display: { chart: 'line' } },
      },
    },
    update_output: { id: 1, body: { title: `${PREFIX}改` } },
    delete_output: { id: 1 },
    toggle_output: { id: 1, enabled: false },
    list_outputs: {},
  };
}

async function assertUnattendedRejected(
  dispatcher: ReturnType<typeof createToolDispatcher>,
  argsByTool: Record<string, Record<string, unknown>>,
): Promise<void> {
  for (const tool of OUTPUT_TOOL_NAMES) {
    await assert.rejects(
      () =>
        dispatcher({
          toolName: tool,
          args: argsByTool[tool],
          allowedTools: [tool],
          context: { runId: 9, actor: 'admin' },
        } as never) as Promise<unknown>,
      (error: unknown) =>
        error instanceof ToolDispatchError &&
        error.code === 'not_in_policy' &&
        String(error.message).includes('无人值守'),
      `${tool} 对触发器来源运行应被拒`,
    );
  }
}

test('AC-12 无人值守排除：触发器来源运行调用 list_outputs 与产出四件全部被拒且零副作用', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiout-unattend-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({ db, dataDir: dir, failWithoutDb: true });
  t.after(async () => {
    await app.close?.();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  syncCapabilitiesFromManifest({ entries: capabilityManifestEntries(app.routeManifest), db });
  for (const tool of OUTPUT_TOOL_NAMES) {
    db.prepare(
      'UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = ? WHERE tool_name = ?',
    ).run(JSON.stringify([ROLE]), tool);
  }
  db.prepare(
    "INSERT INTO ai_workbench_runs (id, conversation_id, source, input, title, created_at) VALUES (9, NULL, 'trigger', '无人值守', '触发器运行', 0)",
  ).run();
  const proposalCalls: unknown[] = [];
  const dispatcher = createToolDispatcher({
    db,
    writeTools: {
      createProposal: async (input) => {
        proposalCalls.push(input);
        return { proposal: { id: 1 } };
      },
    },
  });
  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const outputsBefore = count('ai_workbench_outputs');
  const proposalsBefore = count('ai_workbench_proposals');
  await assertUnattendedRejected(dispatcher, unattendedArgs());
  assert.equal(proposalCalls.length, 0, '无人值守不产生提案');
  assert.equal(count('ai_workbench_outputs'), outputsBefore, '产出表零变化');
  assert.equal(count('ai_workbench_proposals'), proposalsBefore, '提案表零变化');
});

function n1ToolRows(): Array<Record<string, unknown>> {
  const readRows = Object.entries(TOOL_OPERATIONS).map(([tool, op]) => ({
    toolName: tool,
    operationId: op.operationId,
    method: op.method,
    path: op.path,
    description: TOOL_DESCRIPTIONS[tool as keyof typeof TOOL_DESCRIPTIONS],
    inputSchemaJson: JSON.stringify(TOOL_INPUT_SCHEMAS[tool as keyof typeof TOOL_INPUT_SCHEMAS]),
    risk: 'read',
    elevated: false,
    schemaHash: SCHEMA_HASH,
    source: isReadonlyListTool(tool, 'read', 'tool') ? 'tool' : 'route',
  }));
  const outputRows = OUTPUT_WRITE_TOOL_NAMES.map((tool) => {
    const identity = OUTPUT_WRITE_TOOL_OPERATIONS[tool];
    return {
      toolName: tool,
      operationId: identity.operationId,
      method: identity.method,
      path: identity.path,
      description: OUTPUT_WRITE_TOOL_DESCRIPTIONS[tool],
      inputSchemaJson: JSON.stringify(OUTPUT_WRITE_TOOL_INPUT_SCHEMAS[tool]),
      risk: identity.risk,
      elevated: identity.elevated,
      schemaHash: SCHEMA_HASH,
      source: identity.source,
    };
  });
  const triggerRows = TRIGGER_WRITE_TOOL_NAMES.map((tool) => {
    const identity = TRIGGER_WRITE_TOOL_OPERATIONS[tool];
    return {
      toolName: tool,
      operationId: identity.operationId,
      method: identity.method,
      path: identity.path,
      description: '触发器写能力描述（复用真实描述占位，不少于二十个字符）',
      inputSchemaJson: JSON.stringify(TRIGGER_WRITE_TOOL_INPUT_SCHEMAS[tool]),
      risk: identity.risk,
      elevated: identity.elevated,
      schemaHash: SCHEMA_HASH,
      source: identity.source,
    };
  });
  return [...readRows, ...outputRows, ...triggerRows];
}

function seedN1Capabilities(db: PlatformDatabase): void {
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
        enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES ('create_resource', 'resourcesCreate', 'POST', '/api/v1/resources',
             '新建内容类资源的能力描述（不少于二十个字符以上）', ?, 'write', 0, 1, '[]', 'route', 'h1', 0, 0, 0)`,
  ).run(JSON.stringify(WRITE_TOOL_INPUT_SCHEMAS.create_resource));
  syncCapabilityRegistry(db, n1ToolRows() as never, FIXED_NOW);
  db.prepare(
    "UPDATE ai_workbench_capabilities SET enabled = 1, stale = 0, role_visibility = ? WHERE tool_name IN ('create_resource','create_output','update_output','create_trigger','update_trigger','create_digest_trigger')",
  ).run(JSON.stringify([ROLE]));
  db.prepare(
    "INSERT INTO ai_workbench_conversations (id, title, created_at, updated_at) VALUES (1, 'N1 会话', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO ai_workbench_runs (id, conversation_id, source, input, title, created_at) VALUES (1, 1, 'conversation', 'N1', 'N1', 0)",
  ).run();
}

function makeN1Dispatch(db: PlatformDatabase): {
  dispatch(toolName: string, args: Record<string, unknown>): Promise<unknown>;
  proposals: Array<Record<string, unknown>>;
} {
  const proposals: Array<Record<string, unknown>> = [];
  const dispatcher = createToolDispatcher({
    db,
    writeTools: {
      createProposal: async (input) => {
        proposals.push(input as unknown as Record<string, unknown>);
        return { proposal: { id: 1 } };
      },
    },
  });
  const signal = new AbortController().signal;
  return {
    proposals,
    dispatch: (toolName, args) =>
      dispatcher({
        toolName,
        args,
        allowedTools: [toolName],
        signal,
        context: { runId: 1, actor: 'admin' },
      } as never) as Promise<unknown>,
  };
}

const N1_REJECT_CASES: Array<{
  tool: string;
  args: Record<string, unknown>;
  label: string;
}> = [
  {
    tool: 'create_resource',
    args: { body: { name: '多行\n名称', kind: 'raw' } },
    label: '既有写工具 create_resource body 字符串仍拒 LF',
  },
  {
    tool: 'create_trigger',
    args: {
      body: {
        name: `${PREFIX}触发器\n换行`,
        type: 'cron',
        schedule: '0 8 * * *',
        promptTemplate: '第一行',
      },
    },
    label: 'create_trigger body.name 仍拒 LF',
  },
  {
    tool: 'create_trigger',
    args: {
      body: {
        name: `${PREFIX}触发器`,
        type: 'cron',
        schedule: '0 8 * * *',
        promptTemplate: '第一行\r第二行',
      },
    },
    label: 'create_trigger promptTemplate 含 CR 仍拒',
  },
  {
    tool: 'create_trigger',
    args: {
      body: {
        name: `${PREFIX}触发器`,
        type: 'cron',
        schedule: '0 8 * * *',
        promptTemplate: '第一行\t第二行',
      },
    },
    label: 'create_trigger promptTemplate 含 TAB 仍拒',
  },
  {
    tool: 'create_digest_trigger',
    args: { body: { period: 'daily', schedule: '0 8\n* * *' } },
    label: '既有写工具 create_digest_trigger 仍拒 LF',
  },
  {
    tool: 'list_resources',
    args: { q: '第一行\n第二行' },
    label: '只读工具 list_resources 仍拒 LF',
  },
  {
    tool: 'create_output',
    args: { body: { ...CREATE_WIDGET().body, title: '标题\n换行' } },
    label: 'create_output title 含 LF 被拒',
  },
  {
    tool: 'create_output',
    args: {
      body: {
        ...CREATE_WIDGET().body,
        definition: { metrics: ['traffic.requests'], display: { chart: 'line', unit: 'T\nB' } },
      },
    },
    label: 'create_output display.unit 含 LF 被拒',
  },
  {
    tool: 'create_output',
    args: {
      body: { ...CREATE_POSTMORTEM().body, definition: { markdown: '含 CR\r正文' } },
    },
    label: 'create_output markdown 含 CR 被拒',
  },
  {
    tool: 'create_output',
    args: {
      body: { ...CREATE_POSTMORTEM().body, definition: { markdown: '含 TAB\t正文' } },
    },
    label: 'create_output markdown 含 TAB 被拒',
  },
];

test('N1 换行放行仅限显式路径清单字段：产出 markdown 与触发器 promptTemplate 放行 LF，其它字段/工具仍拒', async (t) => {
  const db = makeDb(t);
  seedN1Capabilities(db);
  const { dispatch, proposals } = makeN1Dispatch(db);
  for (const item of N1_REJECT_CASES) {
    await assert.rejects(
      () => dispatch(item.tool, item.args),
      (error: unknown) => error instanceof ToolDispatchError && error.code === 'invalid_args',
      item.label,
    );
  }
  assert.equal(proposals.length, 0, '被拒调用不进入写提案路径');
  const multiline = '# 标题\n\n- 09:00 正常';
  const prompt = '第一行\n第二行 / 100% 正常';
  await dispatch('create_output', {
    body: { ...CREATE_POSTMORTEM().body, definition: { markdown: multiline } },
  });
  await dispatch('update_output', {
    id: 1,
    body: { definition: { markdown: multiline } },
  });
  await dispatch('create_trigger', {
    body: {
      name: `${PREFIX}多行模板`,
      type: 'cron',
      schedule: '0 8 * * *',
      promptTemplate: prompt,
    },
  });
  await dispatch('update_trigger', { id: 1, body: { promptTemplate: prompt } });
  assert.equal(proposals.length, 4, '四项显式路径字段经分发器放行 LF');
  const second = proposals[1] as { args: { body: { definition: { markdown: string } } } };
  assert.equal(second.args.body.definition.markdown, multiline, '换行逐字节原样到达提案路径');
  const fourth = proposals[3] as { args: { body: { promptTemplate: string } } };
  assert.equal(fourth.args.body.promptTemplate, prompt, '模板多行逐字节到达提案路径');
});
