/*
 * 密钥级费用/用量限额配置：AC-10 校验/持久化/视图/审计与 auth identity。
 * 只使用临时 DATA_DIR 与合成假值；不测试 /ai/usage scope=key（属于统计任务）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { auditRows, closeB3b, createB3bApp, json, tableCount } from './helpers/b3b-app.ts';
import { keyRowToIdentity } from '../src/modules/b3b/aggregates/access-keys/auth.js';
import {
  normalizeKeyBudgetFields,
  validateKeyBudget,
} from '../src/modules/b3b/aggregates/access-keys/budget.js';
import {
  createAccessKeyRepository,
  type AccessKeyRepository,
} from '../src/modules/b3b/aggregates/access-keys/repository.js';

const TOKEN = 'ak-key-budget-admin-token-0001';
const TOKEN_MSG = 'Token 限额必须是 0–1000000000000 的整数';
const COST_MSG = '费用限额必须是 0–1000000000 的数字';
const COST_DECIMALS_MSG = '费用限额最多 6 位小数';
const SOFT_MSG = '软阈值必须是 50–95 的整数';
const HARD_MSG = '硬限额动作必须是 reject 或 warn';
const AT_LEAST_ONE_MSG = '开启密钥限额时至少填写一项限额';
const UNKNOWN_FIELD_MSG = '不支持的预算字段';
const NOT_OBJECT_MSG = '预算配置必须是对象';
const NON_AI_MSG = '只有 AI 聚合支持密钥限额';

type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string;
  contentType?: string;
};
type InjectOptions = {
  method: string;
  url: string;
  payload?: unknown;
  headers?: Record<string, string>;
};
type Context = Omit<Awaited<ReturnType<typeof createB3bApp>>, 'request' | 'app'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
  app: Awaited<ReturnType<typeof createB3bApp>>['app'] & {
    inject: (options: InjectOptions) => Promise<HttpResult>;
  };
};
type BudgetView = {
  enabled: boolean;
  dailyTokens: number | null;
  monthlyTokens: number | null;
  dailyCost: number | null;
  monthlyCost: number | null;
  softPercent: number;
  hardAction: string;
};
type KeyView = {
  id: number;
  name: string;
  remark: string;
  mask: string;
  enabled: boolean;
  requestCount: number;
  quota: {
    enabled: boolean;
    rpm: number | null;
    tpm: number | null;
    concurrency: number | null;
  } | null;
  budget: BudgetView | null;
};
type FieldError = { path: string; message: string };
type ApiError = { error: { code: string; fieldErrors: FieldError[] } };

let seq = 0;

function nextName(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}`;
}

function budgetValue(overrides: Partial<BudgetView> = {}): BudgetView {
  return {
    enabled: false,
    dailyTokens: null,
    monthlyTokens: null,
    dailyCost: null,
    monthlyCost: null,
    softPercent: 80,
    hardAction: 'reject',
    ...overrides,
  };
}

async function createAiAggregate(context: Context) {
  const resource = await context.request('POST', '/api/v1/resources', {
    body: {
      name: 'KB AI 资源',
      kind: 'ai_model',
      ai: {
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:1',
        model: 'kb-model',
        auth: 'none',
        endpoints: [{ type: 'chat', path: '/v1/chat/completions', method: 'POST' }],
      },
    },
  });
  assert.equal(resource.statusCode, 201, resource.payload);
  const response = await context.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'KB AI 聚合',
      kind: 'ai',
      accessToken: TOKEN,
      config: {
        mode: 'primary_backup',
        targets: [
          {
            resourceId: json(resource).data.resource.id,
            model: 'kb-model',
            type: 'chat',
            mapping: 'kb-model',
            priority: 10,
            weight: 10,
          },
        ],
      },
    },
  });
  assert.equal(response.statusCode, 201, response.payload);
  return json(response).data.aggregate as { id: number; name: string };
}

async function createRulesAggregate(context: Context) {
  const resource = await context.request('POST', '/api/v1/resources', {
    body: {
      name: 'KB 规则资源',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN-SUFFIX,kb.example,PROXY\n',
    },
  });
  assert.equal(resource.statusCode, 201, resource.payload);
  const response = await context.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'KB 规则聚合',
      kind: 'rules',
      accessToken: TOKEN,
      ruleIds: [json(resource).data.resource.id],
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    },
  });
  assert.equal(response.statusCode, 201, response.payload);
  return json(response).data.aggregate as { id: number; name: string };
}

async function listKeys(context: Context, aggregateId: number): Promise<KeyView[]> {
  const response = await context.request('GET', `/api/v1/aggregates/${aggregateId}/keys`);
  assert.equal(response.statusCode, 200, response.payload);
  return json(response).data as KeyView[];
}

function storedBudgetText(context: Context, keyId: number): string | null {
  const row = context.db
    .prepare('SELECT budget_json FROM aggregate_access_keys WHERE id = ?')
    .get(keyId) as { budget_json: string | null } | undefined;
  assert.ok(row, '密钥行必须存在');
  return row.budget_json;
}

function lastAuditDetail(context: Context, action: string): Record<string, unknown> {
  const rows = auditRows(context.db, action);
  const last = rows.at(-1);
  assert.ok(last, `缺少审计 ${action}`);
  return JSON.parse(last.detail) as Record<string, unknown>;
}

function expectStatus(response: HttpResult, status: number) {
  assert.equal(response.statusCode, status, response.payload);
}

async function assertKb01FullBudget(context: Context, url: string, aiId: number) {
  const initial = await listKeys(context, aiId);
  assert.equal(initial[0].budget, null, '初始密钥无 budget_json 返回 null');
  assert.equal(Object.hasOwn(initial[0], 'budget'), true);

  const full = budgetValue({
    enabled: true,
    dailyTokens: 1000,
    monthlyTokens: 50000,
    dailyCost: 12.5,
    monthlyCost: 300.123456,
    softPercent: 75,
    hardAction: 'warn',
  });
  const created = await context.request('POST', url, {
    body: { name: '全量限额', budget: full },
  });
  expectStatus(created, 201);
  const createdBody = json(created).data as { key: KeyView; secret: string };
  assert.deepEqual(createdBody.key.budget, full);
  assert.equal(JSON.parse(storedBudgetText(context, createdBody.key.id) || 'null').dailyCost, 12.5);
  const createAudit = lastAuditDetail(context, 'aggregate.key_create');
  assert.deepEqual(createAudit.fields, ['name', 'remark', 'budget']);
  assert.deepEqual(createAudit.budget, full);
  assert.equal(Object.hasOwn(createAudit, 'quota'), false);
  assert.equal(JSON.stringify(createAudit).includes(createdBody.secret), false);
  assert.equal(JSON.stringify(createAudit).includes('****'), false);
}

async function assertKb01ZeroAndStringCost(context: Context, url: string) {
  const zero = await context.request('POST', url, {
    body: { name: '零限额', budget: { enabled: true, dailyTokens: 0 } },
  });
  expectStatus(zero, 201);
  assert.deepEqual(
    (json(zero).data as { key: KeyView }).key.budget,
    budgetValue({ enabled: true, dailyTokens: 0 }),
  );

  const costText = await context.request('POST', url, {
    body: {
      name: '字符串费用',
      budget: { enabled: true, dailyCost: '12.340000', softPercent: 95, hardAction: 'reject' },
    },
  });
  expectStatus(costText, 201);
  assert.deepEqual(
    (json(costText).data as { key: KeyView }).key.budget,
    budgetValue({ enabled: true, dailyCost: 12.34, softPercent: 95 }),
  );
}

async function assertKb01DisabledRetained(context: Context, url: string, aiId: number) {
  const disabled = await context.request('POST', url, {
    body: {
      name: '关闭保留',
      budget: {
        enabled: false,
        dailyTokens: 100,
        monthlyCost: 2.5,
        softPercent: 50,
        hardAction: 'warn',
      },
    },
  });
  expectStatus(disabled, 201);
  const disabledBudget = budgetValue({
    enabled: false,
    dailyTokens: 100,
    monthlyCost: 2.5,
    softPercent: 50,
    hardAction: 'warn',
  });
  assert.deepEqual((json(disabled).data as { key: KeyView }).key.budget, disabledBudget);
  const listed = await listKeys(context, aiId);
  assert.deepEqual(listed.find((item) => item.name === '关闭保留')?.budget, disabledBudget);
  assert.equal(
    listed.every((item) => Object.hasOwn(item, 'budget')),
    true,
    '列表每行都带 budget 字段',
  );
}

async function assertKb01EmptyAndOmitted(context: Context, url: string) {
  const emptyOff = await context.request('POST', url, {
    body: { name: '关闭全空', budget: { enabled: false } },
  });
  expectStatus(emptyOff, 201);
  const emptyOffKey = (json(emptyOff).data as { key: KeyView }).key;
  assert.equal(emptyOffKey.budget, null);
  assert.equal(storedBudgetText(context, emptyOffKey.id), null);
  const emptyAudit = lastAuditDetail(context, 'aggregate.key_create');
  assert.deepEqual(emptyAudit.fields, ['name', 'remark']);
  assert.equal(Object.hasOwn(emptyAudit, 'budget'), false);

  const omitted = await context.request('POST', url, { body: { name: '未配置' } });
  expectStatus(omitted, 201);
  const omittedKey = (json(omitted).data as { key: KeyView }).key;
  assert.equal(omittedKey.budget, null);
  assert.equal(storedBudgetText(context, omittedKey.id), null);
}

test('KB-01 AI 密钥创建/列表返回 budget：全字段、默认值、0、关闭保留与清空', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const ai = await createAiAggregate(context);
  const url = `/api/v1/aggregates/${ai.id}/keys`;
  await assertKb01FullBudget(context, url, ai.id);
  await assertKb01ZeroAndStringCost(context, url);
  await assertKb01DisabledRetained(context, url, ai.id);
  await assertKb01EmptyAndOmitted(context, url);
});

test('KB-02 非 AI 聚合任何 budget 字段返回 422，视图恒为 null', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const rules = await createRulesAggregate(context);
  const url = `/api/v1/aggregates/${rules.id}/keys`;
  const before = tableCount(context.db, 'aggregate_access_keys');

  for (const budget of [{ enabled: true, dailyTokens: 100 }, null, {}, [], true, 1, 'bad']) {
    const response = await context.request('POST', url, {
      body: { name: nextName('非AI'), budget },
    });
    expectStatus(response, 422);
    const error = json(response) as ApiError;
    assert.equal(error.error.code, 'validation_failed');
    assert.equal(error.error.fieldErrors[0].path, 'body.budget');
    assert.equal(error.error.fieldErrors[0].message, NON_AI_MSG);
  }
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), before, '失败不建密钥行');
  assert.equal(auditRows(context.db, 'aggregate.key_create').length, 0);
  const missingName = await context.request('POST', url, { body: { budget: null } });
  expectStatus(missingName, 422);
  const missingNameError = json(missingName) as ApiError;
  assert.equal(missingNameError.error.fieldErrors[0].path, 'body.budget');
  assert.equal(missingNameError.error.fieldErrors[0].message, NON_AI_MSG);

  const existing = (await listKeys(context, rules.id))[0];
  assert.equal(existing.budget, null);
  for (const budget of [null, { enabled: true, dailyTokens: 1 }]) {
    const response = await context.request('PATCH', `${url}/${existing.id}`, {
      body: { name: '不应改名', budget },
    });
    expectStatus(response, 422);
    const error = json(response) as ApiError;
    assert.equal(error.error.fieldErrors[0].path, 'body.budget');
    assert.equal(error.error.fieldErrors[0].message, NON_AI_MSG);
  }
  const unchanged = (await listKeys(context, rules.id))[0];
  assert.equal(unchanged.name, existing.name);
  assert.equal(unchanged.budget, null);

  const ok = await context.request('POST', url, { body: { name: '无预算键' } });
  expectStatus(ok, 201);
  assert.equal((json(ok).data as { key: KeyView }).key.budget, null);
});

type Kb03Key = {
  keyId: number;
  secret: string;
  initialBudget: BudgetView;
  initialText: string;
};

async function createKb03Key(context: Context, url: string): Promise<Kb03Key> {
  const created = await context.request('POST', url, {
    body: {
      name: '更新对象',
      quota: { enabled: true, rpm: 10, tpm: null, concurrency: null },
      budget: { enabled: true, dailyTokens: 100 },
    },
  });
  expectStatus(created, 201);
  const keyId = (json(created).data as { key: KeyView }).key.id;
  const secret = (json(created).data as { secret: string }).secret;
  const initialBudget = budgetValue({ enabled: true, dailyTokens: 100 });
  const initialText = storedBudgetText(context, keyId);
  assert.ok(initialText);
  const initialAudit = lastAuditDetail(context, 'aggregate.key_create');
  assert.deepEqual(initialAudit.quota, {
    enabled: true,
    rpm: 10,
    tpm: null,
    concurrency: null,
  });
  assert.deepEqual(initialAudit.budget, initialBudget);
  return { keyId, secret, initialBudget, initialText };
}

async function assertKb03PartialPatches(context: Context, url: string, key: Kb03Key) {
  const { keyId, initialBudget, initialText } = key;
  const renamed = await context.request('PATCH', `${url}/${keyId}`, {
    body: { name: '更新对象改名' },
  });
  expectStatus(renamed, 200);
  const renamedKey = (json(renamed).data as { key: KeyView }).key;
  assert.deepEqual(renamedKey.budget, initialBudget);
  assert.equal(storedBudgetText(context, keyId), initialText, '缺省 budget 不改写旧值');
  let detail = lastAuditDetail(context, 'aggregate.key_update');
  assert.deepEqual(detail.fields, ['name']);
  assert.equal(Object.hasOwn(detail, 'budget'), false);
  assert.equal(Object.hasOwn(detail, 'quota'), false);

  const sameBudget = await context.request('PATCH', `${url}/${keyId}`, {
    body: { budget: initialBudget },
  });
  expectStatus(sameBudget, 200);
  detail = lastAuditDetail(context, 'aggregate.key_update');
  assert.deepEqual(detail.fields, []);
  assert.equal(Object.hasOwn(detail, 'budget'), false);
  assert.deepEqual((json(sameBudget).data as { key: KeyView }).key.budget, initialBudget);

  const quotaOnly = await context.request('PATCH', `${url}/${keyId}`, {
    body: { quota: { enabled: true, rpm: 20, tpm: null, concurrency: null } },
  });
  expectStatus(quotaOnly, 200);
  const quotaOnlyKey = (json(quotaOnly).data as { key: KeyView }).key;
  assert.deepEqual(quotaOnlyKey.budget, initialBudget);
  assert.equal(quotaOnlyKey.quota?.rpm, 20);
  detail = lastAuditDetail(context, 'aggregate.key_update');
  assert.deepEqual(detail.fields, ['quota']);
  assert.deepEqual(detail.quota, { enabled: true, rpm: 20, tpm: null, concurrency: null });
  assert.equal(Object.hasOwn(detail, 'budget'), false);
}

async function assertKb03BudgetLifecycle(context: Context, url: string, key: Kb03Key) {
  const { keyId, secret } = key;
  const changed = await context.request('PATCH', `${url}/${keyId}`, {
    body: { budget: { enabled: true, monthlyCost: '5.500000', hardAction: 'warn' } },
  });
  expectStatus(changed, 200);
  const changedBudget = budgetValue({
    enabled: true,
    monthlyCost: 5.5,
    hardAction: 'warn',
  });
  assert.deepEqual((json(changed).data as { key: KeyView }).key.budget, changedBudget);
  let detail = lastAuditDetail(context, 'aggregate.key_update');
  assert.deepEqual(detail.fields, ['budget']);
  assert.deepEqual(detail.budget, changedBudget);
  assert.equal(Object.hasOwn(detail, 'quota'), false);
  assert.equal(JSON.stringify(detail).includes(secret), false);

  const cleared = await context.request('PATCH', `${url}/${keyId}`, { body: { budget: null } });
  expectStatus(cleared, 200);
  assert.equal((json(cleared).data as { key: KeyView }).key.budget, null);
  assert.equal(storedBudgetText(context, keyId), null);
  detail = lastAuditDetail(context, 'aggregate.key_update');
  assert.deepEqual(detail.fields, ['budget']);
  assert.equal(Object.hasOwn(detail, 'budget'), true);
  assert.equal(detail.budget, null);

  const clearedAgain = await context.request('PATCH', `${url}/${keyId}`, { body: { budget: {} } });
  expectStatus(clearedAgain, 200);
  detail = lastAuditDetail(context, 'aggregate.key_update');
  assert.deepEqual(detail.fields, []);
  assert.equal(Object.hasOwn(detail, 'budget'), false);
}

async function assertKb03DisableAndBoth(context: Context, url: string, key: Kb03Key) {
  const { keyId, secret } = key;
  const disabledRetained = await context.request('PATCH', `${url}/${keyId}`, {
    body: { budget: { enabled: false, dailyTokens: 7 } },
  });
  expectStatus(disabledRetained, 200);
  assert.deepEqual(
    (json(disabledRetained).data as { key: KeyView }).key.budget,
    budgetValue({ enabled: false, dailyTokens: 7 }),
  );
  const clearedByEmptyOff = await context.request('PATCH', `${url}/${keyId}`, {
    body: { budget: { enabled: false } },
  });
  expectStatus(clearedByEmptyOff, 200);
  assert.equal((json(clearedByEmptyOff).data as { key: KeyView }).key.budget, null);
  assert.equal(storedBudgetText(context, keyId), null);
  let detail = lastAuditDetail(context, 'aggregate.key_update');
  assert.deepEqual(detail.fields, ['budget']);
  assert.equal(detail.budget, null);

  const both = await context.request('PATCH', `${url}/${keyId}`, {
    body: {
      quota: { enabled: false, rpm: null, tpm: null, concurrency: null },
      budget: { enabled: true, dailyTokens: 5 },
    },
  });
  expectStatus(both, 200);
  detail = lastAuditDetail(context, 'aggregate.key_update');
  assert.deepEqual(detail.fields, ['quota', 'budget']);
  assert.deepEqual(detail.quota, { enabled: false, rpm: null, tpm: null, concurrency: null });
  assert.deepEqual(detail.budget, budgetValue({ enabled: true, dailyTokens: 5 }));
  assert.equal(
    JSON.stringify(auditRows(context.db, 'aggregate.key_update')).includes(secret),
    false,
  );
}

test('KB-03 更新 budget：缺省保持、null/{} 清除、关闭清空与审计字段', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const ai = await createAiAggregate(context);
  const url = `/api/v1/aggregates/${ai.id}/keys`;
  const key = await createKb03Key(context, url);
  await assertKb03PartialPatches(context, url, key);
  await assertKb03BudgetLifecycle(context, url, key);
  await assertKb03DisableAndBoth(context, url, key);
});

function expectFieldErrors(response: HttpResult, expected: Array<[string, string]>) {
  assert.equal(response.statusCode, 422, response.payload);
  const error = json(response) as ApiError;
  assert.equal(error.error.code, 'validation_failed');
  for (const [path, message] of expected) {
    const hit = error.error.fieldErrors.find(
      (item) => item.path === path && item.message === message,
    );
    assert.ok(hit, `缺少字段错误 ${path} ${message}: ${response.payload}`);
  }
  return error.error.fieldErrors;
}

const KB04_INVALID_CASES: Array<[Record<string, unknown>, string, string]> = [
  [{ enabled: true, dailyTokens: -1 }, 'body.budget.dailyTokens', TOKEN_MSG],
  [{ enabled: true, dailyTokens: 1.5 }, 'body.budget.dailyTokens', TOKEN_MSG],
  [{ enabled: true, dailyTokens: 1_000_000_000_001 }, 'body.budget.dailyTokens', TOKEN_MSG],
  [{ enabled: true, dailyTokens: '0x10' }, 'body.budget.dailyTokens', TOKEN_MSG],
  [{ enabled: true, dailyTokens: '1e3' }, 'body.budget.dailyTokens', TOKEN_MSG],
  [{ enabled: true, dailyTokens: true }, 'body.budget.dailyTokens', TOKEN_MSG],
  [{ enabled: true, dailyTokens: {} }, 'body.budget.dailyTokens', TOKEN_MSG],
  [{ enabled: true, monthlyTokens: [] }, 'body.budget.monthlyTokens', TOKEN_MSG],
  [{ enabled: true, monthlyTokens: 2.5 }, 'body.budget.monthlyTokens', TOKEN_MSG],
  [{ enabled: true, dailyCost: -0.01 }, 'body.budget.dailyCost', COST_MSG],
  [{ enabled: true, dailyCost: 1000000000.1 }, 'body.budget.dailyCost', COST_MSG],
  [{ enabled: true, dailyCost: 1.1234567 }, 'body.budget.dailyCost', COST_DECIMALS_MSG],
  [{ enabled: true, dailyCost: '1.1234567' }, 'body.budget.dailyCost', COST_DECIMALS_MSG],
  [{ enabled: true, dailyCost: 1e-7 }, 'body.budget.dailyCost', COST_MSG],
  [{ enabled: true, dailyCost: '1e3' }, 'body.budget.dailyCost', COST_MSG],
  [{ enabled: true, dailyCost: '0x10' }, 'body.budget.dailyCost', COST_MSG],
  [{ enabled: true, dailyCost: 'abc' }, 'body.budget.dailyCost', COST_MSG],
  [{ enabled: true, dailyCost: true }, 'body.budget.dailyCost', COST_MSG],
  [{ enabled: true, dailyCost: {} }, 'body.budget.dailyCost', COST_MSG],
  [{ enabled: true, monthlyCost: -1 }, 'body.budget.monthlyCost', COST_MSG],
  [{ enabled: true, monthlyCost: '0.1234567' }, 'body.budget.monthlyCost', COST_DECIMALS_MSG],
  [{ enabled: true, dailyTokens: 100, softPercent: 49 }, 'body.budget.softPercent', SOFT_MSG],
  [{ enabled: true, dailyTokens: 100, softPercent: 96 }, 'body.budget.softPercent', SOFT_MSG],
  [{ enabled: true, dailyTokens: 100, softPercent: 80.5 }, 'body.budget.softPercent', SOFT_MSG],
  [{ enabled: true, dailyTokens: 100, softPercent: '0x50' }, 'body.budget.softPercent', SOFT_MSG],
  [{ enabled: true, dailyTokens: 100, softPercent: true }, 'body.budget.softPercent', SOFT_MSG],
  [{ enabled: true, dailyTokens: 100, hardAction: 'pause' }, 'body.budget.hardAction', HARD_MSG],
  [{ enabled: true, dailyTokens: 100, hardAction: ['warn'] }, 'body.budget.hardAction', HARD_MSG],
  [{ enabled: true, dailyTokens: 100, hardAction: true }, 'body.budget.hardAction', HARD_MSG],
  [{ enabled: true, dailyTokens: 100, hardAction: {} }, 'body.budget.hardAction', HARD_MSG],
  [
    { enabled: true, dailyTokens: 100, weeklyTokens: 1 },
    'body.budget.weeklyTokens',
    UNKNOWN_FIELD_MSG,
  ],
  [{ enabled: true, weeklyCost: 5 }, 'body.budget.weeklyCost', UNKNOWN_FIELD_MSG],
  [{ enabled: true }, 'body.budget', AT_LEAST_ONE_MSG],
  [
    { enabled: true, dailyTokens: null, monthlyTokens: '', dailyCost: null, monthlyCost: '  ' },
    'body.budget',
    AT_LEAST_ONE_MSG,
  ],
];

async function assertKb04InvalidPayloads(context: Context, url: string, rowsBefore: number) {
  for (const [budget, path, message] of KB04_INVALID_CASES) {
    const response = await context.request('POST', url, {
      body: { name: '预算非法', budget },
    });
    expectFieldErrors(response, [[path, message]]);
  }

  for (const budget of [[], true, 1, 'bad']) {
    const response = await context.request('POST', url, {
      body: { name: '非对象', budget },
    });
    const errors = expectFieldErrors(response, [['body.budget', NOT_OBJECT_MSG]]);
    assert.equal(errors.length, 1);
  }

  const multi = await context.request('POST', url, {
    body: {
      name: '多错误',
      budget: {
        enabled: true,
        dailyTokens: -1,
        monthlyCost: '1.1234567',
        softPercent: 200,
        hardAction: 'pause',
      },
    },
  });
  const multiErrors = expectFieldErrors(multi, [
    ['body.budget.dailyTokens', TOKEN_MSG],
    ['body.budget.monthlyCost', COST_DECIMALS_MSG],
    ['body.budget.softPercent', SOFT_MSG],
    ['body.budget.hardAction', HARD_MSG],
  ]);
  assert.equal(multiErrors.length, 4);
  assert.equal(multi.payload.includes('1.1234567'), false, '错误不回显提交原值');
  assert.equal(multi.payload.includes('pause'), false, '错误不回显提交原值');
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), rowsBefore);
  assert.equal(auditRows(context.db, 'aggregate.key_create').length, 0);
}

test('KB-04 创建/更新预算校验：字段消息、非对象、未知字段、开启全空与多错误', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const ai = await createAiAggregate(context);
  const url = `/api/v1/aggregates/${ai.id}/keys`;
  const rowsBefore = tableCount(context.db, 'aggregate_access_keys');
  await assertKb04InvalidPayloads(context, url, rowsBefore);

  const valid = await context.request('POST', url, {
    body: { name: '更新校验对象', budget: { enabled: true, dailyTokens: 10 } },
  });
  expectStatus(valid, 201);
  const keyId = (json(valid).data as { key: KeyView }).key.id;
  const beforeUpdate = storedBudgetText(context, keyId);
  const badUpdate = await context.request('PATCH', `${url}/${keyId}`, {
    body: { budget: { enabled: true, dailyTokens: -5 } },
  });
  expectFieldErrors(badUpdate, [['body.budget.dailyTokens', TOKEN_MSG]]);
  assert.equal(storedBudgetText(context, keyId), beforeUpdate, '校验失败不写库');
  assert.equal(auditRows(context.db, 'aggregate.key_update').length, 0);
});

function unitErrors(input: unknown, options?: { aggregateKind?: unknown }): FieldError[] {
  try {
    validateKeyBudget(input, options);
  } catch (error) {
    const extra = (error as { extra?: { fieldErrors?: FieldError[] } }).extra;
    if (extra?.fieldErrors) return extra.fieldErrors;
    throw error;
  }
  assert.fail('期望预算校验失败');
}

function assertKb05InvalidFields() {
  const tokenErr = (value: unknown) => {
    const errors = normalizeKeyBudgetFields({ dailyTokens: value }).errors;
    assert.deepEqual(errors, [{ path: 'body.budget.dailyTokens', message: TOKEN_MSG }]);
  };
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    tokenErr(value);
  }
  for (const value of [true, false, {}, [], '0x10', '1e3', '1.5', 1.5, -1]) {
    tokenErr(value);
  }
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const errors = normalizeKeyBudgetFields({ dailyCost: value }).errors;
    assert.deepEqual(errors, [{ path: 'body.budget.dailyCost', message: COST_MSG }]);
  }
  for (const value of [true, false, {}, [], '0x10', '1e3', '1e-7', 'abc', 1e-7, -0.1]) {
    const errors = normalizeKeyBudgetFields({ dailyCost: value }).errors;
    assert.deepEqual(errors, [{ path: 'body.budget.dailyCost', message: COST_MSG }]);
  }
  for (const value of [1.1234567, '1.1234567']) {
    const errors = normalizeKeyBudgetFields({ dailyCost: value }).errors;
    assert.deepEqual(errors, [{ path: 'body.budget.dailyCost', message: COST_DECIMALS_MSG }]);
  }
  for (const value of [
    [1.1234567, COST_DECIMALS_MSG],
    ['0.0000001', COST_DECIMALS_MSG],
    [1000000000.1, COST_MSG],
    ['1e3', COST_MSG],
    [true, COST_MSG],
    [{}, COST_MSG],
    [[], COST_MSG],
  ] as Array<[unknown, string]>) {
    const errors = normalizeKeyBudgetFields({ monthlyCost: value[0] }).errors;
    assert.deepEqual(errors, [{ path: 'body.budget.monthlyCost', message: value[1] }]);
  }
  assert.deepEqual(normalizeKeyBudgetFields({ softPercent: 50, hardAction: 'warn' }).errors, []);
  assert.deepEqual(normalizeKeyBudgetFields({ softPercent: 95, hardAction: 'reject' }).errors, []);
  assert.deepEqual(normalizeKeyBudgetFields({ softPercent: '80.5' }).errors, [
    { path: 'body.budget.softPercent', message: SOFT_MSG },
  ]);
  assert.deepEqual(normalizeKeyBudgetFields({ hardAction: ['warn'] }).errors, [
    { path: 'body.budget.hardAction', message: HARD_MSG },
  ]);
}

function assertKb05MaxAndEnabled() {
  const max = normalizeKeyBudgetFields({
    enabled: true,
    dailyTokens: 1_000_000_000_000,
    monthlyTokens: '0',
    dailyCost: '1000000000.000000',
    monthlyCost: 0.123456,
    softPercent: 50,
    hardAction: 'warn',
  });
  assert.deepEqual(max.errors, []);
  assert.deepEqual(max.value, {
    enabled: true,
    dailyTokens: 1_000_000_000_000,
    monthlyTokens: 0,
    dailyCost: 1_000_000_000,
    monthlyCost: 0.123456,
    softPercent: 50,
    hardAction: 'warn',
  });

  for (const [enabled, expected] of [
    ['true', true],
    ['1', true],
    ['on', true],
    ['false', false],
    ['0', false],
    ['off', false],
    [true, true],
    [false, false],
  ] as Array<[unknown, boolean]>) {
    const result = normalizeKeyBudgetFields({ enabled, dailyTokens: 1 });
    assert.deepEqual(result.errors, [], `enabled=${String(enabled)}`);
    assert.equal(result.value.enabled, expected);
    assert.equal(result.value.dailyTokens, 1);
  }
}

function assertKb05UnknownAndGuards() {
  const unknown = normalizeKeyBudgetFields({ weeklyTokens: 1, enabled: true });
  assert.ok(
    unknown.errors.some(
      (item) => item.path === 'body.budget.weeklyTokens' && item.message === UNKNOWN_FIELD_MSG,
    ),
  );

  assert.deepEqual(unitErrors({ enabled: true }, { aggregateKind: 'ai' }), [
    { path: 'body.budget', message: AT_LEAST_ONE_MSG },
  ]);
  assert.deepEqual(unitErrors({}, { aggregateKind: 'rules' }), [
    { path: 'body.budget', message: NON_AI_MSG },
  ]);
  assert.deepEqual(unitErrors(null, { aggregateKind: 'rules' }), [
    { path: 'body.budget', message: NON_AI_MSG },
  ]);
  assert.deepEqual(unitErrors([], { aggregateKind: 'ai' }), [
    { path: 'body.budget', message: NOT_OBJECT_MSG },
  ]);
  assert.equal(validateKeyBudget(undefined, { aggregateKind: 'rules' }).provided, false);
  assert.deepEqual(validateKeyBudget({}, { aggregateKind: 'ai' }), {
    provided: true,
    value: null,
  });
  assert.deepEqual(validateKeyBudget(null, { aggregateKind: 'ai' }), {
    provided: true,
    value: null,
  });
}

test('KB-05 单元校验：NaN/Infinity/布尔/对象/数组/hex/指数/边界与启用字符串', () => {
  assertKb05InvalidFields();
  assertKb05MaxAndEnabled();
  assertKb05UnknownAndGuards();
});

type Kb06Created = { keyId: number; keyCipher: string; budget: BudgetView };

async function setupKb06Identity(
  context: Context,
  repo: AccessKeyRepository,
  aiId: number,
  url: string,
): Promise<Kb06Created> {
  const budget = budgetValue({
    enabled: true,
    dailyTokens: 1000,
    dailyCost: 9.5,
    softPercent: 85,
    hardAction: 'warn',
  });
  const created = await context.request('POST', url, { body: { name: '身份对象', budget } });
  expectStatus(created, 201);
  const createdData = json(created).data as { key: KeyView; secret: string };
  const keyId = createdData.key.id;
  const row = repo.findRow(aiId, keyId);
  assert.ok(row);
  const identity = keyRowToIdentity(row);
  assert.deepEqual(identity.budget, budget);
  assert.equal(identity.mask, row.key_hint);
  assert.equal(identity.name, '身份对象');
  assert.equal(JSON.stringify(identity).includes(createdData.secret), false);
  return { keyId, keyCipher: row.key_cipher, budget };
}

async function assertKb06RotateAndEnabled(
  context: Context,
  repo: AccessKeyRepository,
  aiId: number,
  url: string,
  created: Kb06Created,
) {
  const { keyId, budget } = created;
  const rotated = await context.request('POST', `${url}/${keyId}/rotate`, { body: {} });
  expectStatus(rotated, 200);
  assert.deepEqual((json(rotated).data as { key: KeyView }).key.budget, budget);
  const rotatedRow = repo.findRow(aiId, keyId);
  assert.ok(rotatedRow);
  assert.deepEqual(keyRowToIdentity(rotatedRow).budget, budget);
  assert.notEqual(rotatedRow.key_cipher, created.keyCipher);

  for (const enabled of [false, true]) {
    const response = await context.request('PATCH', `${url}/${keyId}/enabled`, {
      body: { enabled },
    });
    expectStatus(response, 200);
    assert.deepEqual((json(response).data as { key: KeyView }).key.budget, budget);
  }
  const afterEnabled = repo.findRow(aiId, keyId);
  assert.ok(afterEnabled);
  assert.deepEqual(keyRowToIdentity(afterEnabled).budget, budget);
}

async function assertKb06CorruptAndDelete(
  context: Context,
  repo: AccessKeyRepository,
  aiId: number,
  url: string,
  keyId: number,
) {
  context.db
    .prepare("UPDATE aggregate_access_keys SET budget_json = '{bad-json' WHERE id = ?")
    .run(keyId);
  const corruptRow = repo.findRow(aiId, keyId);
  assert.ok(corruptRow);
  assert.equal(keyRowToIdentity(corruptRow).budget, null);
  assert.equal((await listKeys(context, aiId)).find((item) => item.id === keyId)?.budget, null);

  const deleted = await context.request('DELETE', `${url}/${keyId}`);
  assert.equal(deleted.statusCode, 204);
  assert.equal(repo.findRow(aiId, keyId), null);
  const recreated = await context.request('POST', url, { body: { name: '身份对象再次' } });
  expectStatus(recreated, 201);
  const recreatedKey = (json(recreated).data as { key: KeyView }).key;
  assert.notEqual(recreatedKey.id, keyId);
  assert.equal(recreatedKey.budget, null);
}

async function assertKb06InitialAndRules(
  context: Context,
  repo: AccessKeyRepository,
  aiId: number,
) {
  const initial = repo.findRow(aiId, (await listKeys(context, aiId))[0]?.id);
  assert.ok(initial);
  assert.equal(keyRowToIdentity(initial).budget, null);

  const rules = await createRulesAggregate(context);
  const rulesKey = (await listKeys(context, rules.id))[0];
  const rulesRow = repo.findRow(rules.id, rulesKey.id);
  assert.ok(rulesRow);
  assert.equal(keyRowToIdentity(rulesRow).budget, null);
  assert.equal(rulesKey.budget, null);
}

test('KB-06 轮换/启停保留 budget、删除随行删除；auth identity 带 budget', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const repo = createAccessKeyRepository(context.db);
  const ai = await createAiAggregate(context);
  const url = `/api/v1/aggregates/${ai.id}/keys`;
  const created = await setupKb06Identity(context, repo, ai.id, url);
  await assertKb06RotateAndEnabled(context, repo, ai.id, url, created);
  await assertKb06CorruptAndDelete(context, repo, ai.id, url, created.keyId);
  await assertKb06InitialAndRules(context, repo, ai.id);
});
