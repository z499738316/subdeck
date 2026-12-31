/*
 * 触发器服务层校验、cron 语法与只读接口（Phase 2 批次 1，AC-06 / AC-02 / AC-03 / AC-12）：
 * - V 组：§4.2 校验规则正反路径（同一服务函数生成时与批准时结论一致，AC-06-9）；
 * - cron：N2 修订裁决（croner 库支持范围 = 本批支持范围）正反用例 + DoS 防护；
 * - R 组：只读端点 17/18（空态 / 列表倒序与字段集合 / 详情 404 / 非法参数 422 /
 *   令牌不回传深扫 / no-store / 鉴权矩阵 401-403-403-200 / 无写端点契约负面断言）；
 * - Y 组：M12 静态断言（表名引用白名单、b6a 与 runtime 零命中、后台任务清单不变、
 *   运行表唯一 INSERT、无 trigger_id / ai.trigger.fired 写入）。
 * 全部合成数据：临时 DATA_DIR（700）用后清理；唯一前缀 aitrig-p2b1-。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import type { PlatformDatabase } from '../src/types/db.js';
import {
  CRON_SCHEDULE_SYNTAX_NOTE,
  nextFireTime,
  validateCronSchedule,
} from '../src/modules/ai-workbench/triggers/cron-schedule.js';
import { validateTriggerBody } from '../src/modules/ai-workbench/triggers/validate.js';
import { TRIGGER_AUDIT_ACTIONS } from '../src/modules/ai-workbench/triggers/audit.js';
import { triggerDomain } from '../src/modules/ai-workbench/triggers/domain.js';
import { insertTrigger } from '../src/modules/ai-workbench/triggers/store.js';
import { BACKGROUND_TASK_NAMES } from '../src/modules/b6a/tasks.js';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';
import { createPatContext } from './helpers/pat-app.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = 'aitrig-p2b1-';

function depsOf(db: PlatformDatabase) {
  return {
    agentIdByName: (name: string) => {
      const row = db
        .prepare('SELECT id FROM ai_workbench_agents WHERE name = ? AND enabled = 1')
        .get(name) as { id: number } | undefined;
      return row ? Number(row.id) : null;
    },
    nameTaken: (name: string, excludeId?: number) => {
      const row = db.prepare('SELECT id FROM ai_workbench_triggers WHERE name = ?').get(name) as
        { id: number } | undefined;
      if (!row) return false;
      return excludeId === undefined || Number(row.id) !== Number(excludeId);
    },
  };
}

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aitrig-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

// ---------------------------------------------------------------------------
// cron（N2 修订裁决：croner 库支持范围 = 本批支持范围；T3-02 防护不放松）
// ---------------------------------------------------------------------------

test('触发器 cron：合法表达式通过（标准 5 段；MAJ-1 收紧口径）', () => {
  const accepted = [
    '*/15 * * * *',
    '30 8 * * *',
    '0 9 * * 1-5',
    '0 0 1,15 * *',
    '0-30/5 * * * *',
    '0 0 1 1 *',
    '0 0 * * 0',
    '0 0 * * 7',
    '0 0 29 2 *',
    '59 23 31 12 *',
    '0 0 ? * *',
    '0,15,30 * * * *',
  ];
  for (const pattern of accepted) {
    assert.equal(validateCronSchedule(pattern).ok, true, `应接受 ${pattern}`);
  }
});

test('触发器 cron：库拒绝的非法值逐类拒绝且文案为固定中文（不回显原值）', () => {
  // MAJ-1 每类拒绝反例：段数越界（秒位 / 年位）、字符越界（别名 / 宏 / L W # +）、
  // 数值语义（库解析层：范围 / 步进 / 回绕）、其余。
  const rejected = [
    '* * * * * *', // 6 段（秒位）
    '* * * * * * *', // 7 段（秒位 + 年位）
    '0 0 12 1 1 * 2030', // 7 段年位（终审建议表达式）
    '0 8 * jan mon', // 英文月别名
    '0 8 * * mon-fri', // 英文周别名
    '0 12 1 * +MON', // + AND 语法 + 别名
    '@daily',
    '@annually',
    '0 0 L * *',
    '0 0 * * 1#1',
    '0 0 LW * *',
    'abc * * * *',
    '60 * * * *',
    '0 24 * * *',
    '0 0 32 * *',
    '0 0 * 13 *',
    '0 0 * * 8',
    '*/0 * * * *',
    '59-0 * * * *',
    '',
  ];
  for (const pattern of rejected) {
    const result = validateCronSchedule(pattern);
    assert.equal(result.ok, false, `应拒绝 ${JSON.stringify(pattern)}`);
    assert.match(String(result.error), /时间表达式/u, '文案指明是时间表达式的问题');
    if (String(pattern).length > 0) {
      assert.ok(!String(result.error).includes(String(pattern)), '失败文案不回显原值');
    }
  }
});

test('触发器 cron：文案 / 头注释与文档四处同口径（MAJ-1 单一事实来源一致性断言）', () => {
  const source = fs.readFileSync(
    new URL('../src/modules/ai-workbench/triggers/cron-schedule.ts', import.meta.url),
    'utf8',
  );
  const doc = fs.readFileSync(new URL('../docs/ai-workbench-mcp.md', import.meta.url), 'utf8');
  const decisions = fs.readFileSync(
    new URL('../docs/dependency-decisions.md', import.meta.url),
    'utf8',
  );
  // 四处都声明「标准 5 段」且都含「不支持秒位与年位」字样（文案同步的机器锁定）。
  for (const text of [source, doc, decisions, CRON_SCHEDULE_SYNTAX_NOTE]) {
    assert.ok(text.includes('标准 5 段'), '口径必须声明标准 5 段');
    assert.ok(text.includes('不支持秒位与年位'), '口径必须声明不支持秒位与年位');
  }
  // 旧口径残留扫描：任何地方不得再写「5/6/7 段」「别名由库拒绝」。
  for (const [label, text] of [
    ['cron-schedule.ts', source],
    ['ai-workbench-mcp.md', doc],
    ['dependency-decisions.md', decisions],
  ] as const) {
    assert.ok(!text.includes('5/6/7 段'), `${label} 残留旧口径「5/6/7 段」`);
    assert.ok(!text.includes('别名由库拒绝'), `${label} 残留旧口径「别名由库拒绝」`);
  }
});

test('触发器 cron：先限长再解析（10KB 输入毫秒级返回）、类型非法拒绝', () => {
  const huge = `${'*'.repeat(4)} ${'0-59,'.repeat(2000)}`;
  const started = Date.now();
  const result = validateCronSchedule(huge);
  assert.equal(result.ok, false);
  assert.ok(Date.now() - started < 200, '限长前置，超长输入不触发解析回溯');
  assert.equal(validateCronSchedule(42).ok, false, '非字符串拒绝');
});

test('触发器 cron：nextFireTime 单一事实来源（paused 不注册调度）+ croner 库已声明为运行时依赖', () => {
  const next = nextFireTime('30 8 * * *', new Date('2027-01-01T00:00:00Z'));
  assert.ok(next instanceof Date, '返回下次触发时间');
  assert.equal(next?.getHours() === 8 || next?.getUTCHours() === 8, true, '落在 8 点档');
  assert.equal(nextFireTime('bad * * * *'), null, '解析失败返回 null');
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  assert.match(
    String(pkg.dependencies.croner ?? ''),
    /^\d+\.\d+\.\d+$/,
    'croner 为精确版本运行时依赖',
  );
});

// ---------------------------------------------------------------------------
// 服务层校验（V1–V10）
// ---------------------------------------------------------------------------

function baseBody(): Record<string, unknown> {
  return {
    name: `${PREFIX}每日巡检`,
    type: 'cron',
    schedule: '30 8 * * *',
    promptTemplate: '生成巡检摘要并发给值班角色',
  };
}

function validate(
  db: PlatformDatabase,
  body: Record<string, unknown>,
  mode: 'create' | 'update' = 'create',
  existingType?: 'cron' | 'event',
  excludeId?: number,
) {
  return validateTriggerBody(body, depsOf(db), {
    mode,
    ...(existingType ? { existingType } : {}),
    ...(excludeId !== undefined ? { excludeId } : {}),
  });
}

test('触发器校验 V1/V2/V5：名称、类型、模板的正反路径', (t) => {
  const db = makeDb(t);
  const ok = validate(db, baseBody());
  assert.equal(ok.ok, true);
  assert.equal(ok.value?.name, `${PREFIX}每日巡检`);
  // V1 名称：空 / 纯空白 / 超长 / 不可见字符。
  for (const name of ['', '   ', '名'.repeat(65)]) {
    const result = validate(db, { ...baseBody(), name });
    assert.equal(result.ok, false, `应拒绝名称 ${JSON.stringify(name.slice(0, 6))}…`);
  }
  const invisible = validate(db, { ...baseBody(), name: `${PREFIX}隐藏\u200B名` });
  assert.equal(invisible.ok, false, '零宽字符拒绝');
  assert.match(String(invisible.errors?.[0]), /不可见字符/u);
  // 唯一性预检：先落库一行再校验同名。
  insertTrigger(db, {
    ...(ok.value as unknown as Record<string, never>),
    createdBy: 'proposal',
    now: 0,
  } as never);
  const duplicate = validate(db, baseBody());
  assert.equal(duplicate.ok, false);
  assert.match(String(duplicate.errors?.[0]), /同名触发器/u);
  // V2 类型：webhook 专用文案；枚举外拒绝（换名避开前置用例已落库的同名行）。
  const webhook = validate(db, { ...baseBody(), name: `${PREFIX}webhook尝试`, type: 'webhook' });
  assert.equal(webhook.ok, false);
  assert.match(String(webhook.errors?.[0]), /暂未开放/u);
  assert.match(String(webhook.errors?.[0]), /cron.*event|定时.*事件/u, '文案提示当前可用类型');
  assert.equal(validate(db, { ...baseBody(), name: `${PREFIX}timer`, type: 'timer' }).ok, false);
  // V5 模板：缺失 / 纯空白 / 不可见字符。
  for (const promptTemplate of ['', '  ']) {
    assert.equal(validate(db, { ...baseBody(), promptTemplate }).ok, false);
  }
  const promptInvisible = validate(db, {
    ...baseBody(),
    name: `${PREFIX}另一名字`,
    promptTemplate: '含\u202E双向覆盖',
  });
  assert.match(String(promptInvisible.errors?.[0]), /不可见字符/u);
});

function assertCronEventMutualExclusion(db: ReturnType<typeof initDb>['db']): void {
  // cron 缺 schedule。
  const missingSchedule = validate(db, {
    name: `${PREFIX}a`,
    type: 'cron',
    promptTemplate: '模板',
  });
  assert.match(String(missingSchedule.errors?.[0]), /时间表达式/u);
  // cron 带 eventKey。
  const withKey = validate(db, { ...baseBody(), eventKey: 'service_down' });
  assert.match(String(withKey.errors?.[0]), /事件键只适用于事件触发器/u);
  // event 缺 eventKey / 格式非法 / 带 schedule。
  const eventBase = { name: `${PREFIX}事件`, type: 'event', promptTemplate: '模板' };
  assert.match(String(validate(db, eventBase).errors?.[0]), /事件键/u);
  assert.match(
    String(validate(db, { ...eventBase, eventKey: 'BAD KEY!' }).errors?.[0]),
    /事件键只能/u,
  );
  assert.match(
    String(validate(db, { ...eventBase, eventKey: `${'a'.repeat(65)}` }).errors?.[0]),
    /事件键只能/u,
  );
  assert.match(
    String(
      validate(db, { ...eventBase, eventKey: 'service_down', schedule: '0 9 * * *' }).errors?.[0],
    ),
    /时间表达式只适用于定时触发器/u,
  );
}

function assertLegalValuesPreserved(db: ReturnType<typeof initDb>['db']): void {
  const eventOk = validate(db, {
    name: `${PREFIX}事件`,
    type: 'event',
    eventKey: 'service_down',
    promptTemplate: '模板',
  });
  assert.equal(eventOk.ok, true);
  assert.equal(eventOk.value?.event_key, 'service_down');
  assert.equal(eventOk.value?.schedule, null);
  const cronOk = validate(db, baseBody());
  assert.equal(cronOk.value?.schedule, '30 8 * * *');
  assert.equal(cronOk.value?.event_key, null);
}

/** V10：update 携带 type / enabled / webhook_token 的拒绝（域层对用户原始入参检查）。 */
function assertForbiddenUpdateKeys(db: ReturnType<typeof initDb>['db']): void {
  insertTrigger(db, {
    name: `${PREFIX}类型不可改行`,
    type: 'cron',
    schedule: '0 8 * * *',
    event_key: null,
    filter: '{}',
    agent_id: null,
    prompt_template: '模板',
    delivery: '{}',
    dedupe: '{}',
    createdBy: 'proposal',
    now: 0,
  });
  const rowId = (db.prepare('SELECT id FROM ai_workbench_triggers LIMIT 1').get() as { id: number })
    .id;
  const domain = triggerDomain(db, 'update');
  const withType = domain.dryRun({ id: rowId, body: { type: 'event' } });
  assert.equal(withType.ok, false, 'update 携带 type 拒绝（域层）');
  assert.match(String(withType.errors?.[0]), /类型不可修改/u);
  const withEnabled = domain.dryRun({ id: rowId, body: { enabled: false } });
  assert.match(String(withEnabled.errors?.[0]), /enabled 不可由提案指定/u);
  const withToken = domain.dryRun({ id: rowId, body: { webhook_token: 'x' } });
  assert.match(String(withToken.errors?.[0]), /webhook_token 不可由提案指定/u);
}

test('触发器校验 V3：类型互斥（cron 必有 schedule 无 eventKey；event 反之）', (t) => {
  const db = makeDb(t);
  assertCronEventMutualExclusion(db);
  assertLegalValuesPreserved(db);
});

test('触发器校验 V10：修改不可改 type / enabled / webhook_token（域层原始入参检查）', (t) => {
  const db = makeDb(t);
  assertForbiddenUpdateKeys(db);
});

const JSON_FIELD_LABELS: Record<string, string> = {
  filter: '过滤',
  delivery: '投递',
  dedupe: '去重',
};

function assertJsonFieldShapes(db: ReturnType<typeof initDb>['db']): void {
  for (const field of ['filter', 'delivery', 'dedupe'] as const) {
    const label = JSON_FIELD_LABELS[field];
    assert.ok(
      validate(db, { ...baseBody(), [field]: [1, 2] }).errors?.some((message) =>
        message.includes(label),
      ),
      `${field} 数组拒绝`,
    );
    assert.ok(validate(db, { ...baseBody(), [field]: 'x' }).errors?.length, `${field} 标量拒绝`);
    assert.ok(
      validate(db, { ...baseBody(), [field]: { nested: { deep: 1 } } }).errors?.length,
      `${field} 嵌套对象值拒绝`,
    );
    assert.ok(
      validate(db, { ...baseBody(), [field]: { big: 'x'.repeat(5000) } }).errors?.length,
      `${field} 超体积拒绝`,
    );
  }
}

function assertJsonLegalAndDefaults(db: ReturnType<typeof initDb>['db']): void {
  const withJson = validate(db, {
    ...baseBody(),
    filter: { field: 'monitorId', op: 'eq', value: '3' },
    delivery: { channelIds: [1, 2], deepLink: false },
    dedupe: { cooldownSeconds: 300, suppressDuplicate: true },
  });
  assert.equal(withJson.ok, true, '形状合法的三个 JSON 字段通过');
  assert.deepEqual(JSON.parse(withJson.value?.filter ?? '{}'), {
    field: 'monitorId',
    op: 'eq',
    value: '3',
  });
  assert.deepEqual(JSON.parse(withJson.value?.delivery ?? '{}'), {
    channelIds: [1, 2],
    deepLink: false,
  });
  assert.equal(validate(db, baseBody()).value?.filter, '{}', '省略 = 默认空对象');
}

function assertAgentAndForbiddenKeys(db: ReturnType<typeof initDb>['db']): void {
  // V7 指定角色：不存在拒绝；存在存 id；省略存 null（= 自动）。
  assert.match(
    String(validate(db, { ...baseBody(), agent: '不存在的角色' }).errors?.[0]),
    /角色不存在/u,
  );
  const withAgent = validate(db, { ...baseBody(), agent: '通用助手' });
  assert.equal(withAgent.ok, true);
  assert.equal(typeof withAgent.value?.agent_id, 'number');
  assert.equal(validate(db, baseBody()).value?.agent_id, null);
  // V8：enabled / webhook_token 键一律拒绝（任何模式）。
  assert.match(
    String(validate(db, { ...baseBody(), enabled: true }).errors?.[0]),
    /enabled 不可由提案指定/u,
  );
  assert.match(
    String(validate(db, { ...baseBody(), webhook_token: 'x' }).errors?.[0]),
    /webhook_token 不可由提案指定/u,
  );
  // MIN-9 修正：update 的禁键检查针对【用户原始入参】（rawBody）——本函数在 update 模式
  // 由域层传入合并体 + rawBody；直接调 validate 时以 body 即原始入参（须含必填字段）。
  const updateWithToken = validate(
    db,
    {
      name: `${PREFIX}raw`,
      type: 'cron',
      schedule: '0 9 * * *',
      promptTemplate: '模板',
      webhook_token: 'x',
    },
    'update',
    'cron',
  );
  assert.equal(updateWithToken.ok, false, 'update 原始入参含 webhook_token 被拒');
  assert.match(String(updateWithToken.errors?.[0]), /webhook_token 不可由提案指定/u);
}

test('触发器校验 V6/V7/V8：JSON 字段形状、指定角色、enabled 与 webhook_token 键拒绝；V9 一致性', (t) => {
  const db = makeDb(t);
  assertJsonFieldShapes(db);
  assertJsonLegalAndDefaults(db);
  assertAgentAndForbiddenKeys(db);
  // V9 一致性：同一非法输入的结论与错误码稳定（同一函数、同一结论）。
  assert.deepEqual(
    validate(db, { ...baseBody(), name: '' }).errors,
    validate(db, { ...baseBody(), name: '' }).errors,
  );
});

// ---------------------------------------------------------------------------
// 只读接口（R 组，AC-02 / AC-03）
// ---------------------------------------------------------------------------

interface RGroupContext {
  app: Awaited<ReturnType<typeof createB3aApp>>['app'];
  db: Awaited<ReturnType<typeof createB3aApp>>['db'];
  cookie: string;
  withAgentId: number;
}

async function prepareRGroup(t: { after(fn: () => unknown): unknown }): Promise<RGroupContext> {
  const { app, db, dir } = await createB3aApp();
  t.after(async () => closeB3a({ app, db, dir }));
  const { cookie } = await setupAdmin(app);
  return { app, db, cookie, withAgentId: 0 };
}

/** 造 3 行：cron 启用 / event 停用 / cron 带指定角色（insertTrigger 显式列路径）。 */
async function seedRGroupRows(context: RGroupContext): Promise<void> {
  const { db } = context;
  const now = 1_700_000_000_000;
  insertTrigger(db, {
    name: `${PREFIX}列表-定时`,
    type: 'cron',
    schedule: '0 8 * * *',
    event_key: null,
    filter: '{}',
    agent_id: null,
    prompt_template: '列表模板一',
    delivery: '{}',
    dedupe: '{}',
    createdBy: 'proposal',
    now,
  });
  insertTrigger(db, {
    name: `${PREFIX}列表-事件`,
    type: 'event',
    schedule: null,
    event_key: 'service_down',
    filter: '{}',
    agent_id: null,
    prompt_template: '列表模板二',
    delivery: '{}',
    dedupe: '{}',
    enabled: 0,
    createdBy: 'proposal',
    now,
  });
  const agentId = (
    db.prepare('SELECT id FROM ai_workbench_agents WHERE name = ?').get('通用助手') as {
      id: number;
    }
  ).id;
  const withAgent = insertTrigger(db, {
    name: `${PREFIX}列表-指定角色`,
    type: 'cron',
    schedule: '*/15 * * * *',
    event_key: null,
    filter: '{}',
    agent_id: agentId,
    prompt_template: '列表模板三',
    delivery: '{}',
    dedupe: '{}',
    createdBy: 'proposal',
    now,
  });
  context.withAgentId = Number(withAgent.id);
}

/** R1/R6：空态 200 + []，no-store。 */
async function assertEmptyState(context: RGroupContext): Promise<void> {
  const empty = await context.app.inject({
    method: 'GET',
    url: '/api/v1/ai-workbench/triggers',
    headers: { cookie: context.cookie },
  });
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(empty.json(), { data: [] });
  assert.match(empty.headers['cache-control'] ?? '', /no-store/u, 'R6 no-store');
}

/** R2：条目数 = 表行数、编号倒序、字段集合与表值逐项相等、lastFiredAt 空。 */
async function assertListView(context: RGroupContext): Promise<Array<Record<string, unknown>>> {
  const list = await context.app.inject({
    method: 'GET',
    url: '/api/v1/ai-workbench/triggers',
    headers: { cookie: context.cookie },
  });
  assert.equal(list.statusCode, 200);
  const items = list.json().data as Array<Record<string, unknown>>;
  assert.equal(items.length, 3);
  const expectedIds = items.map((item) => Number(item.id)).sort((a, b) => b - a);
  assert.deepEqual(
    items.map((item) => Number(item.id)),
    expectedIds,
    '编号倒序',
  );
  assert.deepEqual(
    [...new Set(items.flatMap((item) => Object.keys(item)))].sort(),
    [
      'agentName',
      'createdAt',
      'enabled',
      'eventKey',
      'id',
      'lastFiredAt',
      'name',
      'schedule',
      'type',
      'updatedAt',
      // 批次 3 翻转（原意图：批 1 十字段；新断言：+ 派生三键——可读说明 / 下次触发 /
      // 预设键，02-ui §16.2-4 服务端派生单一事实来源）。
      'nextFireAt',
      'presetKey',
      'scheduleDescription',
    ].sort(),
    '列表字段集合与契约一致（显式白名单）',
  );
  for (const item of items) {
    assert.equal(item.lastFiredAt, null, 'last_fired_at 本批恒空');
    const row = context.db
      .prepare('SELECT * FROM ai_workbench_triggers WHERE id = ?')
      .get(item.id as number) as Record<string, unknown>;
    assert.equal(item.name, row.name);
    assert.equal(item.type, row.type);
    assert.equal(item.schedule, row.schedule);
    assert.equal(item.eventKey, row.event_key);
    assert.equal(item.enabled, row.enabled === 1);
    assert.equal(item.updatedAt, row.updated_at);
  }
  assert.equal(items[0].agentName, '通用助手', '指定角色按名称回显');
  return items;
}

/** R3/R4：详情单对象（字段不少于列表）、不存在 404 标准错误体、非数字编号 422。 */
async function assertDetailAndErrors(
  context: RGroupContext,
  items: Array<Record<string, unknown>>,
): Promise<void> {
  const detail = await context.app.inject({
    method: 'GET',
    url: `/api/v1/ai-workbench/triggers/${context.withAgentId}`,
    headers: { cookie: context.cookie },
  });
  assert.equal(detail.statusCode, 200);
  const detailBody = detail.json().data as Record<string, unknown>;
  for (const key of Object.keys(items[0]))
    assert.ok(key in detailBody, `详情字段 ${key} 不少于列表`);
  assert.equal(detailBody.promptTemplate, '列表模板三');
  assert.deepEqual(detailBody.filter, {});
  const missing = await context.app.inject({
    method: 'GET',
    url: '/api/v1/ai-workbench/triggers/999999',
    headers: { cookie: context.cookie },
  });
  assert.equal(missing.statusCode, 404);
  assert.equal((missing.json() as { error?: { code?: string } }).error?.code, 'not_found');
  for (const bad of ['not-a-number', '0', 'abc123']) {
    const invalid = await context.app.inject({
      method: 'GET',
      url: `/api/v1/ai-workbench/triggers/${bad}`,
      headers: { cookie: context.cookie },
    });
    assert.equal(invalid.statusCode, 422, `非数字编号 ${bad} 422`);
    assert.equal(
      (invalid.json() as { error?: { code?: string } }).error?.code,
      'validation_failed',
    );
  }
  // R5 令牌不回传：列表与详情响应体深扫。
  for (const payload of [JSON.stringify(items), detail.body]) {
    assert.ok(!payload.includes('webhook_token'), '响应体不出现 webhook_token 字样');
  }
}

/** AC-03-1 鉴权矩阵（PAT 语境用 pat 自带 app——令牌只在其库内有效）。 */
async function assertAuthMatrix(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  readonlyToken: { token: string },
  readwriteToken: { token: string },
): Promise<void> {
  // MIN-13（复验补实）：401/403 均断言标准错误体（error.code/message/requestId）与 no-store。
  const anonymous = await pat.inject('GET', '/api/v1/ai-workbench/triggers');
  assert.equal(anonymous.statusCode, 401, '未登录 401');
  const anonymousBody = anonymous.json() as {
    error?: { code?: string; message?: string; requestId?: string };
  };
  assert.equal(anonymousBody.error?.code, 'unauthorized', '401 标准错误体 error.code');
  assert.ok(String(anonymousBody.error?.message ?? '').length > 0, '401 有 message');
  assert.ok(String(anonymousBody.error?.requestId ?? '').length > 0, '401 有 requestId');
  assert.ok(
    String(anonymous.headers['cache-control'] ?? '').includes('no-store'),
    '401 带 no-store',
  );
  const anonymousDetail = await pat.inject('GET', '/api/v1/ai-workbench/triggers/999999');
  assert.equal(anonymousDetail.statusCode, 401, '未登录详情 401');
  for (const [label, token] of [
    ['只读 PAT', readonlyToken.token],
    ['读写 PAT', readwriteToken.token],
  ] as const) {
    const list = await pat.inject('GET', '/api/v1/ai-workbench/triggers', {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(list.statusCode, 403, `${label} 403（列表）`);
    const listBody = list.json() as {
      error?: { code?: string; message?: string; requestId?: string };
    };
    assert.equal(listBody.error?.code, 'forbidden', `${label} 403 标准错误体 error.code`);
    assert.ok(String(listBody.error?.message ?? '').length > 0, `${label} 403 有 message`);
    assert.ok(String(listBody.error?.requestId ?? '').length > 0, `${label} 403 有 requestId`);
    assert.ok(
      String(list.headers['cache-control'] ?? '').includes('no-store'),
      `${label} 403 带 no-store`,
    );
    const detail = await pat.inject('GET', '/api/v1/ai-workbench/triggers/999999', {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(detail.statusCode, 403, `${label} 403（详情）`);
  }
}

test('触发器只读接口 R1–R6：空态、列表倒序与字段集合、详情、404、422、令牌不回传、no-store、鉴权矩阵', async (t) => {
  // 鉴权矩阵用真实 PAT（登记制：无效令牌 401，只读 / 读写 PAT 均应 403——Cookie-only 登记）。
  const pat = await createPatContext(t);
  const readonlyToken = await pat.createToken({ name: 'ro', permission: 'readonly' });
  const readwriteToken = await pat.createToken({ name: 'rw', permission: 'readwrite' });
  const context = await prepareRGroup(t);
  await assertEmptyState(context);
  await seedRGroupRows(context);
  const items = await assertListView(context);
  await assertDetailAndErrors(context, items);
  await assertAuthMatrix(pat, readonlyToken, readwriteToken);
});

test('触发器只读接口：写入路径零残留终检（webhook 行 0、webhook_token 非空行 0，AC-07-5）', (t) => {
  const db = makeDb(t);
  assert.equal(
    (
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM ai_workbench_triggers WHERE type = 'webhook' OR webhook_token IS NOT NULL",
        )
        .get() as { n: number }
    ).n,
    0,
  );
});

// ---------------------------------------------------------------------------
// M12 静态断言（Y3 / Y5 / T5-01 / T6-01）
// ---------------------------------------------------------------------------

// 批 2 翻转（原意图：批 1 不接入调度；新断言：调度 / 运行 / 事件 / 通知读取仅发生在
// 本批新增模块内——白名单按最终 diff 逐文件列名，b6a 既有文件与 runtime 既有文件仍零命中）。
const TRIGGER_TABLE_REFERENCE_WHITELIST: readonly string[] = Object.freeze([
  'src/platform/migrations/sql/019_ai_workbench_triggers.sql',
  'src/modules/ai-workbench/triggers/store.ts',
  'src/modules/ai-workbench/triggers/view.ts',
  'src/modules/ai-workbench/triggers/validate.ts',
  'src/modules/ai-workbench/triggers/domain.ts',
  'src/modules/ai-workbench/triggers/domain-actions.ts',
  'src/modules/ai-workbench/triggers/domain-shared-internal.ts',
  'src/modules/ai-workbench/triggers/event-feed.ts',
  'src/modules/ai-workbench/triggers/events.ts',
  'src/modules/ai-workbench/triggers/limits.ts',
  'src/modules/ai-workbench/triggers/render.ts',
  'src/modules/ai-workbench/triggers/scheduler.ts',
  'src/modules/ai-workbench/triggers/launch.ts',
  'src/modules/ai-workbench/triggers/bootstrap.ts',
  'src/modules/ai-workbench/triggers/notify.ts',
  'src/modules/ai-workbench/triggers/audit.ts',
  'src/modules/ai-workbench/triggers/cron-schedule.ts',
  'src/modules/ai-workbench/triggers/cron-evaluate.ts',
  'src/modules/ai-workbench/triggers/limit-notice.ts',
  'src/modules/ai-workbench/triggers/runner-bridge.ts',
  // 批次 3 翻转（原意图：批 2 白名单；新断言：值班总结 / 只读列表能力新增读取点）。
  'src/modules/ai-workbench/triggers/digest.ts',
  'src/modules/ai-workbench/triggers/domain-actions-digest.ts',
  'src/modules/ai-workbench/triggers/cron-describe.ts',
  'src/modules/ai-workbench/tools/executors-data.ts',
  'src/modules/ai-workbench/runtime/run-launch.ts',
  'src/platform/migrations/sql/021_ai_trigger_digest_preset.sql',
  'src/modules/ai-workbench/service.ts',
  'src/modules/ai-workbench/proposals/domains.ts',
  'src/modules/b6a/tasks-trigger-scheduler.ts',
  'src/modules/ai-workbench/triggers/event-publisher.ts',
  // 批次 5：删除自定义角色前检查任意触发器引用（启用或停用均计）。
  'src/modules/ai-workbench/roles/role-store.ts',
]);

function forEachSrcFile(callback: (relative: string, text: string) => void): void {
  const stack = [path.join(REPO_ROOT, 'src')];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.sql')) continue;
      callback(
        path.relative(REPO_ROOT, full).split(path.sep).join('/'),
        fs.readFileSync(full, 'utf8'),
      );
    }
  }
}

/** Y5：表名引用文件白名单（迁移 / triggers 模块 / 只读服务 / 契约投影 / 测试之外零命中）。 */
function assertTableReferenceWhitelist(): void {
  const offenders: string[] = [];
  forEachSrcFile((relative, text) => {
    if (
      text.includes('ai_workbench_triggers') &&
      !TRIGGER_TABLE_REFERENCE_WHITELIST.includes(relative)
    ) {
      offenders.push(relative);
    }
  });
  assert.deepEqual(
    offenders,
    [],
    `ai_workbench_triggers 只允许白名单文件引用（越界：${offenders.join(', ')}）`,
  );
  // 批 2 翻转：b6a 既有任务文件仍零命中；新增调度任务文件（tasks-trigger-scheduler.ts）
  // 为白名单化的读取点（调度只发生在本批新增模块）。runtime 既有文件仍零命中。
  for (const entry of fs.readdirSync(path.join(REPO_ROOT, 'src/modules/b6a'))) {
    if (!entry.endsWith('.ts')) continue;
    const text = fs.readFileSync(path.join(REPO_ROOT, 'src/modules/b6a', entry), 'utf8');
    if (entry === 'tasks-trigger-scheduler.ts') continue;
    assert.ok(
      !text.includes('ai_workbench_triggers'),
      `b6a/${entry} 不得读触发器表（调度读取仅限新模块）`,
    );
  }
}

/** T5-01：运行表唯一 INSERT 且 source 字面量 conversation；无触发器两列写入路径。 */
function assertRunInsertInvariants(): void {
  const store = fs.readFileSync(
    path.join(REPO_ROOT, 'src/modules/ai-workbench/runtime/store.ts'),
    'utf8',
  );
  // 批 2 翻转（原意图：会话链路唯一写入点；新断言：会话与触发器两写入点并列受锁定，
  // 会话路径 source 字面量 conversation 不变，触发器路径新增独立 INSERT source='trigger'）。
  assert.equal((store.match(/INSERT INTO ai_workbench_runs/g) ?? []).length, 2);
  assert.match(store, /VALUES \(\?, 'conversation'/, '会话路径 source 字面量为 conversation');
  assert.match(store, /VALUES \(NULL, 'trigger'/, '触发器路径 source 字面量为 trigger');
  const offenders: string[] = [];
  forEachSrcFile((relative, text) => {
    if (relative.includes('migrations')) return;
    // 批 2 翻转：runtime/store.ts 是两写入点的唯一落点（INSERT 语句在文件内正向断言），
    // 其他文件的 INSERT 若带触发器两列 / trigger 来源 → 越界。
    if (relative.endsWith('runtime/store.ts')) return;
    if (/INSERT INTO ai_workbench_runs[\s\S]{0,200}(trigger_id|trigger_type)/.test(text)) {
      offenders.push(relative);
    }
    if (text.includes('source, trigger') && text.includes("'trigger'")) offenders.push(relative);
  });
  assert.deepEqual(offenders, [], `触发器两列 / trigger 来源写入越界：${offenders.join(', ')}`);
}

test('触发器 M12 静态断言：表名引用白名单、b6a 与 runtime 零命中、无调度与事件匹配路径', () => {
  // Y3/批 2 翻转：后台任务清单恰 22 项——仅新增触发器调度一项（追加在末尾），既有 21 项名称与顺序零变化。
  assert.equal(BACKGROUND_TASK_NAMES.length, 22);
  assert.equal(BACKGROUND_TASK_NAMES[21], 'startAiTriggerScheduler');
  assertTableReferenceWhitelist();
  assertRunInsertInvariants();
});

test('触发器审计常量：恰七动作、逐字等于数据模型草案 §1（批 2 启用 fired；返工四增 limit_notice）', () => {
  assert.deepEqual(
    { ...TRIGGER_AUDIT_ACTIONS },
    {
      created: 'ai.trigger.created',
      updated: 'ai.trigger.updated',
      deleted: 'ai.trigger.deleted',
      enabled: 'ai.trigger.enabled',
      disabled: 'ai.trigger.disabled',
      fired: 'ai.trigger.fired',
      limitNotice: 'ai.trigger.limit_notice',
    },
  );
  // 批 2 翻转（原意图：fired 零命中；新断言：fired 仅允许常量与触发成功路径文件）。
  const stack = [path.join(REPO_ROOT, 'src')];
  const offenders: string[] = [];
  const firedWhitelist = [
    'triggers/audit.ts',
    'triggers/scheduler.ts',
    'triggers/launch.ts',
    'triggers/runner-bridge.ts',
    'b6a/tasks-trigger-scheduler.ts',
  ];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.sql')) continue;
      if (fs.readFileSync(full, 'utf8').includes('ai.trigger.fired')) {
        const rel = path.relative(REPO_ROOT, full).split(path.sep).join('/');
        if (!firedWhitelist.some((w) => rel.includes(w))) offenders.push(rel);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `fired 仅允许常量与触发成功路径（越界：${offenders.join(', ')}）`,
  );
});
