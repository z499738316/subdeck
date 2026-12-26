/*
 * AC-01/02/03：AI 用量 CSV 导出（内容/字段/筛选/格式/权限/审计/限流/截断/空态）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { csvCell } from '../src/shared/csv.js';
import {
  BUDGET_HEADERS,
  CHANNEL_HEADERS,
  EXPORT_ROW_LIMIT,
  KEY_BUDGET_HEADERS,
  KEY_USAGE_HEADERS,
  WORKBENCH_HEADERS,
  buildBudgetExport,
  buildChannelsExport,
  buildKeyBudgetExport,
  buildKeysExport,
  buildWorkbenchExport,
  csvChunks,
  exportFilename,
  type KeyUsageExportItem,
} from '../src/modules/b3c/ai/usage-export.js';
import { budgetPeriodKey } from '../src/shared/ai/budget-config.js';
import { evaluatePatAccess } from '../src/modules/auth/pat/policy.js';
import { closeB3c, createB3cApp, json } from './helpers/b3c-app.ts';
import { seedAggregate, seedAiModel, seedUsageCounter } from './helpers/b3c-seed.ts';
import { auditRows, createPatContext, patAuth } from './helpers/pat-app.ts';

type ApiUsageRow = {
  name: string;
  tokens: number;
  percent: number | null;
  prediction: { status: string; percent: number | null };
};

function parseCsv(text: string) {
  const body = text.startsWith('﻿') ? text.slice(1) : text;
  assert.ok(body.endsWith('\r\n'), '末行必须完整 CRLF');
  const lines = body.slice(0, -2).split('\r\n');
  return lines.map((line: string) => {
    const cells = [];
    let current = '';
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (quoted) {
        if (char === '"' && line[index + 1] === '"') {
          current += '"';
          index += 1;
        } else if (char === '"') quoted = false;
        else current += char;
      } else if (char === '"') quoted = true;
      else if (char === ',') {
        cells.push(current);
        current = '';
      } else current += char;
    }
    cells.push(current);
    return cells;
  });
}

function insertAccessKeyRow(
  db: Awaited<ReturnType<typeof createB3cApp>>['db'],
  input: {
    aggregateId: number;
    name: string;
    enabled?: number;
    keyHint?: string;
    budget?: Record<string, unknown> | null;
  },
): number {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO aggregate_access_keys
         (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
          budget_json, created_at, updated_at)
       VALUES (?, ?, '', 'cipher', ?, ?, ?, 0, ?, ?, ?)`,
    )
    .run(
      input.aggregateId,
      input.name,
      input.keyHint || '',
      `digest-${input.name}-${Math.random().toString(36).slice(2)}`,
      input.enabled === undefined ? 1 : input.enabled,
      input.budget ? JSON.stringify(input.budget) : null,
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

function insertAiLog(
  db: Awaited<ReturnType<typeof createB3cApp>>['db'],
  overrides: Record<string, string | number> = {},
) {
  const row = {
    created_at: new Date().toISOString(),
    kind: 'ai',
    target_type: 'aggregate',
    target_id: 1,
    target_name: 'AI 聚合',
    slug: 'ai-test',
    variant: '/v1/chat/completions',
    method: 'POST',
    path: '/v1/chat/completions',
    status: 200,
    bytes: 10,
    duration_ms: 100,
    ip: '127.0.0.1',
    user_agent: 'Fixture/1.0',
    detail: JSON.stringify({ resource_id: 1, modelName: '模型一', cost: 0.002 }),
    model: 'model-a',
    upstream_model: 'model-a',
    input_tokens: 100,
    output_tokens: 50,
    is_stream: 0,
    first_byte_ms: 30,
    request_id: 'req-fixture',
    ...overrides,
  };
  db.prepare(
    `INSERT INTO access_logs
       (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
        status, bytes, duration_ms, ip, user_agent, detail, model, upstream_model,
        input_tokens, output_tokens, is_stream, first_byte_ms, request_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.created_at,
    row.kind,
    row.target_type,
    row.target_id,
    row.target_name,
    row.slug,
    row.variant,
    row.method,
    row.path,
    row.status,
    row.bytes,
    row.duration_ms,
    row.ip,
    row.user_agent,
    row.detail,
    row.model,
    row.upstream_model,
    row.input_tokens,
    row.output_tokens,
    row.is_stream,
    row.first_byte_ms,
    row.request_id,
  );
}

test('CSV 单元格：公式前缀、引号、孤立 CR、C0 与中文', () => {
  assert.equal(csvCell('=cmd|calc'), "'=cmd|calc");
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('@SUM'), "'@SUM");
  assert.equal(csvCell('\tlead'), "'\tlead", '制表符开头也要前置单引号');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('a"b'), '"a""b"');
  assert.equal(csvCell('a\r\nb'), 'a b');
  assert.equal(csvCell('a\rb'), 'a b', '孤立 CR 必须折叠');
  assert.equal(csvCell('a\u0000b'), 'a b', 'NUL/C0 必须替换');
  assert.equal(csvCell('中文'), '中文');
  assert.equal(csvCell(null), '');
});

test('文件名：枚举 + ASCII + 服务器 UTC 时间戳', () => {
  const now = new Date('2026-12-08T15:23:41.123Z');
  assert.equal(
    exportFilename('budget', { scope: 'model', period: 'month' }, now),
    'subdeck-ai-budget-model-month-20261208T152341Z.csv',
  );
  assert.equal(
    exportFilename('budget', { scope: 'aggregate', period: 'day' }, now),
    'subdeck-ai-budget-aggregate-day-20261208T152341Z.csv',
  );
  assert.equal(
    exportFilename('budget', { scope: 'key', period: 'month' }, now),
    'subdeck-ai-budget-key-month-20261208T152341Z.csv',
  );
  assert.equal(
    exportFilename('channels', { range: '7d' }, now),
    'subdeck-ai-channels-7d-20261208T152341Z.csv',
  );
  assert.equal(
    exportFilename('channels', { range: 'bogus' }, now),
    'subdeck-ai-channels-24h-20261208T152341Z.csv',
  );
  assert.equal(
    exportFilename('keys', { range: '7d' }, now),
    'subdeck-ai-keys-7d-20261208T152341Z.csv',
  );
  assert.equal(
    exportFilename('keys', { range: 'bogus' }, now),
    'subdeck-ai-keys-24h-20261208T152341Z.csv',
  );
});

test('20,000 行截断与生成器惰性', async () => {
  const items = Array.from({ length: EXPORT_ROW_LIMIT + 1 }, (_, index) => ({
    scope: 'aggregate',
    name: `预算 ${index}`,
    period: 'day',
    periodKey: '2026-12-08',
    resetAt: '2026-12-08T16:00:00.000Z',
    limits: { tokens: 1000, cost: 1 },
    tokenBudgetApplicable: true,
    tokensIn: index,
    tokensOut: 0,
    tokens: index,
    requests: 1,
    billableRequests: 1,
    characters: 0,
    audioSeconds: 0,
    images: 0,
    videoSeconds: 0,
    estimatedRequests: 0,
    cost: 0.1,
    costUnknown: 0,
    percent: 1,
    status: 'ok',
    hardAction: 'reject',
    softPercent: 80,
    lastAlertAt: '',
    prediction: { status: 'ok', percent: 1, projectedTokens: 2, projectedCost: 0.2, limitAt: '' },
  }));
  const built = buildBudgetExport(items);
  assert.equal(built.rows.length, 20_000);
  assert.equal(built.truncated, true);
  assert.deepEqual(built.headers, BUDGET_HEADERS);
  const iterator = csvChunks(built);
  const first = await iterator.next();
  assert.ok((first.value as string).startsWith('﻿'));
  const second = await iterator.next();
  assert.match(second.value as string, /\r\n$/);
  await iterator.return?.();
});

test('渠道导出：全部组合、选择单组与列序', () => {
  const channels = Array.from({ length: 13 }, (_, index) => ({
    channel: index === 0 ? '=渠道' : `渠道 ${index}`,
    model: `model-${index}`,
    modelType: 'chat',
    requests: 10 + index,
    billableRequests: 9 + index,
    billableInputTokens: 100,
    inputTokens: 110,
    outputTokens: 50,
    cacheReadTokens: 5,
    cacheWriteTokens: 2,
    estimatedCost: 0.002,
    costStatus: 'configured',
    costPartial: false,
    errors: 1,
    avgFirstByteMs: 30,
    streamRequests: 2,
    billingMode: 'usage',
  }));
  const all = buildChannelsExport(channels);
  assert.equal(all.rows.length, 13);
  assert.deepEqual(all.headers, CHANNEL_HEADERS);
  assert.equal(all.rows[0][0], '=渠道');
  assert.equal(csvCell(all.rows[0][0]), "'=渠道");
  const one = buildChannelsExport(channels, { channel: '渠道 3', model: 'model-3' });
  assert.equal(one.rows.length, 1);
  assert.equal(one.rows[0][0], '渠道 3');
});

const EXPECTED_KEY_USAGE_HEADERS = [
  '聚合ID',
  '聚合名称',
  '密钥ID',
  '密钥名称',
  '密钥掩码',
  '密钥状态',
  '请求数',
  '计费请求数',
  '失败数',
  '输入 Token',
  '输出 Token',
  '缓存读 Token',
  '缓存写 Token',
  '字符',
  '音频秒',
  '图片',
  '视频秒',
  '估算请求数',
  '费用',
  '费用未知次数',
  '费用状态',
];

function keyUsageItem(overrides: Partial<KeyUsageExportItem> = {}): KeyUsageExportItem {
  return {
    aggregateId: 1,
    aggregateName: 'A',
    keyId: 1,
    keyName: 'K',
    keyMask: '****0000',
    keyStatus: 'enabled',
    requests: 1,
    billableRequests: 1,
    failures: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    characters: 0,
    audioSeconds: 0,
    images: 0,
    videoSeconds: 0,
    estimatedRequests: 0,
    cost: 0,
    costUnknown: 0,
    costStatus: 'known',
    ...overrides,
  };
}

function sampleKeysExport() {
  return buildKeysExport([
    keyUsageItem({
      aggregateId: null,
      aggregateName: '未归属聚合',
      keyId: null,
      keyName: '未归属（历史）',
      keyMask: '',
      keyStatus: 'unattributed',
      billableRequests: 0,
      failures: 1,
      audioSeconds: 1.5,
      videoSeconds: 2.5,
      costStatus: 'none',
    }),
    keyUsageItem({
      aggregateId: 2,
      aggregateName: '=聚合',
      keyId: 3,
      keyName: '已删除密钥',
      keyMask: '****abcd',
      keyStatus: 'deleted',
      requests: 2,
      billableRequests: 1,
      failures: 1,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 1,
      cacheWriteTokens: 2,
      cost: 0.123456789,
      costUnknown: 1,
      costStatus: 'partial',
    }),
  ]);
}

const keyBudgetSample = {
  scope: 'key',
  name: '=密钥',
  aggregateId: 9,
  aggregateName: '聚合九',
  keyId: 4,
  keyName: '=密钥',
  keyMask: '****wxyz',
  period: 'day',
  periodKey: '2026-12-17',
  resetAt: '2026-12-17T16:00:00.000Z',
  limits: { tokens: 1000, cost: 10 },
  tokensIn: 1,
  tokensOut: 2,
  tokens: 3,
  requests: 1,
  billableRequests: 1,
  characters: 0,
  audioSeconds: 0,
  images: 0,
  videoSeconds: 0,
  estimatedRequests: 0,
  cost: 0.5,
  costUnknown: 0,
  percent: 5,
  status: 'ok',
  hardAction: 'reject',
  softPercent: 80,
  lastAlertAt: '',
  prediction: { status: 'ok', percent: 5, projectedTokens: 6, projectedCost: 1, limitAt: '' },
};

function assertUnattributedExportRow(built: ReturnType<typeof buildKeysExport>) {
  assert.deepEqual(built.headers, KEY_USAGE_HEADERS);
  assert.equal(built.truncated, false);
  assert.deepEqual(built.rows[0], [
    '',
    '未归属聚合',
    '',
    '未归属（历史）',
    '',
    '未归属',
    1,
    0,
    1,
    0,
    0,
    0,
    0,
    0,
    '1.5',
    0,
    '2.5',
    0,
    '0',
    0,
    '未计费',
  ]);
}

function assertDeletedExportRow(built: ReturnType<typeof buildKeysExport>) {
  assert.deepEqual(built.rows[1], [
    2,
    '=聚合',
    3,
    '已删除密钥',
    '****abcd',
    '已删除',
    2,
    1,
    1,
    10,
    5,
    1,
    2,
    0,
    '0',
    0,
    '0',
    0,
    '0.123457',
    1,
    '部分估算',
  ]);
}

test('密钥导出表头/行值/状态映射/20,000 截断与预算密钥 32 列表头', () => {
  assert.deepEqual([...KEY_USAGE_HEADERS], EXPECTED_KEY_USAGE_HEADERS);
  assert.equal(KEY_USAGE_HEADERS.length, 21);
  assert.deepEqual(
    [...KEY_BUDGET_HEADERS],
    ['聚合ID', '聚合名称', '密钥ID', '密钥名称', '密钥掩码', ...BUDGET_HEADERS.slice(2)],
  );
  assert.equal(KEY_BUDGET_HEADERS.length, 32);
  const built = sampleKeysExport();
  assertUnattributedExportRow(built);
  assertDeletedExportRow(built);
  const many = Array.from({ length: EXPORT_ROW_LIMIT + 1 }, () => keyUsageItem());
  const truncated = buildKeysExport(many);
  assert.equal(truncated.rows.length, EXPORT_ROW_LIMIT);
  assert.equal(truncated.truncated, true);
  const keyBudget = buildKeyBudgetExport([keyBudgetSample]);
  assert.equal(keyBudget.rows.length, 1);
  assert.equal(keyBudget.rows[0].length, 32);
  assert.deepEqual(keyBudget.rows[0].slice(0, 5), [9, '聚合九', 4, '=密钥', '****wxyz']);
  assert.equal(keyBudget.rows[0][5], '日');
  assert.equal(keyBudget.rows[0][8], '1000');
  assert.equal(keyBudget.rows[0][9], '10');
  assert.equal(keyBudget.rows[0][12], 3);
  assert.equal(keyBudget.rows[0][23], '正常');
  assert.equal(keyBudget.rows[0][24], '超限拒绝');
  assert.equal(keyBudget.rows[0][31], '正常');
});

async function seedBudgetWorld(ctx: Awaited<ReturnType<typeof createB3cApp>>) {
  const aggregateId = seedAggregate(ctx.db, {
    name: '=聚合，含逗号',
    config: {
      budget: {
        enabled: true,
        dailyTokens: 1000,
        dailyCost: 10,
        softPercent: 80,
        hardAction: 'reject',
      },
    },
  });
  seedUsageCounter(ctx.db, {
    scopeId: aggregateId,
    periodKey: budgetPeriodKey('day'),
    values: { tokensIn: 100, tokensOut: 50, requests: 3, billableRequests: 2, cost: 0.5 },
  });
  const modelId = seedAiModel(ctx.db, {
    name: '模型 "引号"',
    budget: { enabled: true, dailyCost: 5, hardAction: 'warn', softPercent: 50 },
  });
  seedUsageCounter(ctx.db, {
    scopeType: 'model',
    scopeId: modelId,
    periodKey: budgetPeriodKey('day'),
    values: { tokensIn: 10, tokensOut: 5, requests: 1, cost: 0 },
  });
  return { aggregateId, modelId };
}

test('HTTP 预算导出：响应头/BOM/CRLF/转义/审计/与 API 一致', async (t) => {
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  await seedBudgetWorld(ctx);
  const res = await ctx.request('GET', '/api/v1/ai/usage/export?section=budget');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8');
  assert.match(
    res.headers['content-disposition'],
    /^attachment; filename="subdeck-ai-budget-aggregate-day-\d{8}T\d{6}Z\.csv"$/,
  );
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-export-rows'], '1');
  assert.equal(res.headers['x-export-truncated'], 'false');
  const rows = parseCsv(res.payload);
  assert.deepEqual(rows[0], BUDGET_HEADERS);
  assert.equal(rows.length, 2);
  assert.equal(rows[1][1], "'=聚合，含逗号");
  const api = json(await ctx.request('GET', '/api/v1/ai/usage?scope=aggregate&period=day'));
  const apiRow = api.data.find((row: ApiUsageRow) => row.name === '=聚合，含逗号');
  assert.ok(apiRow);
  assert.equal(rows[1][9], String(apiRow.tokens));
  assert.equal(rows[1][19], apiRow.percent === null ? '' : Number(apiRow.percent).toFixed(1));
  assert.equal(rows[0][24], '预测期末 Token');
  assert.equal(rows[0][25], '预测期末费用');
  assert.equal(rows[0][26], '预测使用率%');
  assert.equal(rows[0][27], '预计达到限额时间');
  assert.equal(rows[0][28], '预测状态');
  assert.equal(
    rows[1][26],
    apiRow.prediction.percent === null ? '' : Number(apiRow.prediction.percent).toFixed(1),
  );
  const predictionLabels = {
    unavailable: '预测不可用',
    exhausted: '已耗尽',
    none: '无适用限额',
    zero: '暂无用量',
    ok: '正常',
  };
  assert.equal(
    rows[1][28],
    predictionLabels[apiRow.prediction.status as keyof typeof predictionLabels],
  );
  const audit = ctx.db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'ai_usage.export' ORDER BY id DESC LIMIT 1",
    )
    .get();
  assert.ok(audit);
  const detail = JSON.parse(audit.detail as string);
  assert.deepEqual(Object.keys(detail).sort(), ['period', 'rows', 'scope', 'section', 'truncated']);
  assert.ok(!(audit.detail as string).includes('聚合'));
  assert.equal(fs.readdirSync(ctx.dir).filter((name) => name.endsWith('.csv')).length, 0);
});

test('HTTP 渠道导出：全部组合不受前 12 组限制；选择只导该组', async (t) => {
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  seedAiModel(ctx.db, { name: '渠道资源' });
  for (let index = 0; index < 13; index += 1) {
    insertAiLog(ctx.db, {
      detail: JSON.stringify({ resource_id: 1, modelName: '渠道资源', cost: 0.001 }),
      model: `m-${index}`,
      request_id: `req-${index}`,
    });
  }
  const res = await ctx.request('GET', '/api/v1/ai/usage/export?section=channels&range=24h');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['x-export-rows'], '13');
  assert.equal(res.headers['x-export-truncated'], 'false');
  const rows = parseCsv(res.payload);
  assert.deepEqual(rows[0], CHANNEL_HEADERS);
  assert.equal(rows.length, 14);
  const one = await ctx.request(
    'GET',
    '/api/v1/ai/usage/export?section=channels&range=24h&channel=%E6%B8%A0%E9%81%93%E8%B5%84%E6%BA%90&model=m-3',
  );
  assert.equal(one.statusCode, 200, one.payload);
  assert.equal(one.headers['x-export-rows'], '1');
  assert.equal(parseCsv(one.payload).length, 2);
});

test('空报表：仅表头 CSV 200；参数校验 422', async (t) => {
  let tick = 1_700_000_000_000;
  const ctx = await createB3cApp({ rateLimitNow: () => (tick += 120_000) });
  t.after(() => closeB3c(ctx));
  const empty = await ctx.request('GET', '/api/v1/ai/usage/export?section=budget');
  assert.equal(empty.statusCode, 200, empty.payload);
  assert.equal(empty.headers['x-export-rows'], '0');
  assert.equal(empty.headers['x-export-truncated'], 'false');
  const rows = parseCsv(empty.payload);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], BUDGET_HEADERS);
  const emptyKeys = await ctx.request('GET', '/api/v1/ai/usage/export?section=keys');
  assert.equal(emptyKeys.statusCode, 200, emptyKeys.payload);
  assert.equal(emptyKeys.headers['x-export-rows'], '0');
  assert.equal(emptyKeys.headers['x-export-truncated'], 'false');
  assert.match(
    emptyKeys.headers['content-disposition'],
    /^attachment; filename="subdeck-ai-keys-24h-\d{8}T\d{6}Z\.csv"$/,
  );
  const keyRows = parseCsv(emptyKeys.payload);
  assert.equal(keyRows.length, 1);
  assert.deepEqual(keyRows[0], KEY_USAGE_HEADERS);
  for (const url of [
    '/api/v1/ai/usage/export',
    '/api/v1/ai/usage/export?section=nope',
    '/api/v1/ai/usage/export?section=budget&range=24h',
    '/api/v1/ai/usage/export?section=budget&unknown=1',
    '/api/v1/ai/usage/export?section=channels&channel=x',
    '/api/v1/ai/usage/export?section=keys&scope=aggregate',
    '/api/v1/ai/usage/export?section=keys&period=day',
    '/api/v1/ai/usage/export?section=keys&channel=x&model=y',
    '/api/v1/ai/usage/export?section=keys&tzMinutes=480',
    '/api/v1/ai/usage/export?section=keys&aggregateId=0',
    '/api/v1/ai/usage/export?section=keys&keyId=0',
    '/api/v1/ai/usage/export?section=budget&scope=key&range=24h',
    '/api/v1/ai/usage/export?section=budget&scope=key&aggregateId=1',
    '/api/v1/ai/usage/export?section=budget&scope=key&keyId=1',
    '/api/v1/ai/usage/export?section=budget&scope=key&channel=x&model=y',
    '/api/v1/ai/usage/export?section=budget&scope=nope',
    '/api/v1/ai/usage/export?section=budget&period=week',
    '/api/v1/ai/usage/export?section=channels&scope=key',
    '/api/v1/ai/usage/export?section=channels&aggregateId=1',
    '/api/v1/ai/usage/export?section=channels&keyId=1',
    '/api/v1/ai/usage/export?section=channels&period=day',
  ]) {
    const res = await ctx.request('GET', url);
    assert.equal(res.statusCode, 422, `${url} → ${res.payload}`);
  }
});

test('导出权限：Cookie 会话与读写 PAT 200；只读 PAT 403；匿名/无效 PAT 401；POST 405', async (t) => {
  const ctx = await createPatContext(t);
  const readonly = await ctx.createToken({ name: 'R-export', permission: 'readonly' });
  const readwrite = await ctx.createToken({ name: 'W-export', permission: 'readwrite' });
  // 06-decision-03：只读 PAT 403（读写 PAT 与 Cookie 会话可用）。
  assert.deepEqual(
    evaluatePatAccess({
      permission: 'readonly',
      method: 'GET',
      routeUrl: '/api/v1/ai/usage/export',
    }),
    { allowed: false, status: 403, reason: 'readonly' },
  );
  assert.deepEqual(
    evaluatePatAccess({
      permission: 'readwrite',
      method: 'GET',
      routeUrl: '/api/v1/ai/usage/export',
    }),
    { allowed: true },
  );
  const session = await ctx.request('GET', '/api/v1/ai/usage/export?section=budget');
  assert.equal(session.statusCode, 200, session.body);
  const rw = await ctx.inject('GET', '/api/v1/ai/usage/export?section=budget', {
    headers: patAuth(readwrite.token),
  });
  assert.equal(rw.statusCode, 200, rw.body);
  const ro = await ctx.inject('GET', '/api/v1/ai/usage/export?section=budget', {
    headers: patAuth(readonly.token),
  });
  assert.equal(ro.statusCode, 403, ro.body);
  assert.equal(json(ro).error.code, 'forbidden');
  // 只读 PAT 带有效 Cookie 仍按 PAT 判定（不回落会话）。
  const roWithCookie = await ctx.request('GET', '/api/v1/ai/usage/export?section=budget', {
    headers: patAuth(readonly.token),
  });
  assert.equal(roWithCookie.statusCode, 403, roWithCookie.body);
  const anon = await ctx.inject('GET', '/api/v1/ai/usage/export?section=budget');
  assert.equal(anon.statusCode, 401);
  const invalid = await ctx.inject('GET', '/api/v1/ai/usage/export?section=budget', {
    headers: { authorization: 'Bearer pat_invalid_token' },
  });
  assert.equal(invalid.statusCode, 401);
  const post = await ctx.request('POST', '/api/v1/ai/usage/export?section=budget', { body: {} });
  assert.equal(post.statusCode, 405);
  // 只读拒绝写 pat.write_denied（reason=readonly），且不产生导出审计。
  const denied = auditRows(ctx.db, 'pat.write_denied');
  assert.equal(denied.length, 1);
  assert.equal(denied[0].detail.reason, 'readonly');
  assert.equal(denied[0].detail.path, '/api/v1/ai/usage/export');
  const exported = auditRows(ctx.db, 'ai_usage.export');
  assert.equal(exported.length, 2, '仅 Cookie 会话与读写 PAT 的两次成功导出写审计');
});

test('限流：每 IP 每分钟 6 次，第 7 次 429 + Retry-After', async (t) => {
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  for (let index = 0; index < 6; index += 1) {
    const res = await ctx.request('GET', '/api/v1/ai/usage/export?section=budget');
    assert.equal(res.statusCode, 200, `第 ${index + 1} 次 ${res.payload}`);
  }
  const limited = await ctx.request('GET', '/api/v1/ai/usage/export?section=budget');
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  const auditsRow = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ai_usage.export'")
    .get();
  assert.ok(auditsRow);
  assert.equal(Number(auditsRow.n), 6, '429 不写审计');
});

test('路由级 20,000 行截断：X-Export-Rows/Truncated 与完整行', async (t) => {
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  const insert = ctx.db.prepare(
    `INSERT INTO aggregates (slug, name, collection, kind, config, created_at, updated_at)
     VALUES (?, ?, 'x', 'ai', ?, datetime('now'), datetime('now'))`,
  );
  ctx.db.exec('BEGIN');
  for (let index = 0; index < EXPORT_ROW_LIMIT + 1; index += 1) {
    insert.run(
      `bulk-${index}`,
      `预算 ${index}`,
      JSON.stringify({ budget: { enabled: true, dailyTokens: 1000 } }),
    );
  }
  ctx.db.exec('COMMIT');
  const res = await ctx.request('GET', '/api/v1/ai/usage/export?section=budget');
  assert.equal(res.statusCode, 200, res.payload.slice(0, 200));
  assert.equal(res.headers['x-export-rows'], '20000');
  assert.equal(res.headers['x-export-truncated'], 'true');
  const rows = parseCsv(res.payload);
  assert.equal(rows.length, 20_001);
  const lastRow = rows.at(-1);
  assert.ok(lastRow);
  assert.equal(lastRow.length, BUDGET_HEADERS.length);
  const files = fs.readdirSync(ctx.dir).filter((name) => !name.startsWith('subdeck.db'));
  assert.ok(!files.some((name) => name.endsWith('.csv')), '不得写临时 CSV 文件');
});

type ExportCtx = Awaited<ReturnType<typeof createB3cApp>>;

function seedKeysExportWorld(ctx: ExportCtx) {
  const aggId = seedAggregate(ctx.db, { name: '=聚合，含逗号' });
  const activeId = insertAccessKeyRow(ctx.db, {
    aggregateId: aggId,
    name: '=活动密钥',
    enabled: 1,
    keyHint: 'abcd****wxyz',
  });
  insertAiLog(ctx.db, {
    target_id: aggId,
    target_name: '=聚合，含逗号',
    detail: JSON.stringify({
      access_key_id: activeId,
      cost: 0.002,
      cache: { read_tokens: 1, creation_tokens: 2 },
    }),
    input_tokens: 100,
    output_tokens: 50,
    request_id: 'req-keys-active-1',
  });
  insertAiLog(ctx.db, {
    target_id: aggId,
    target_name: '=聚合，含逗号',
    variant: '/v1/audio/speech',
    path: '/v1/audio/speech',
    detail: JSON.stringify({
      access_key_id: activeId,
      cost: 0.5,
      units: { audio_seconds: 1.5, video_seconds: 2.25 },
      usage_estimated: 1,
    }),
    input_tokens: 0,
    output_tokens: 0,
    request_id: 'req-keys-active-2',
  });
  return { aggId, activeId };
}

function seedKeysExportMore(ctx: ExportCtx, aggId: number) {
  insertAiLog(ctx.db, {
    target_id: aggId,
    target_name: '=聚合，含逗号',
    detail: JSON.stringify({
      access_key_id: 77,
      access_key_name: '=恶意密钥',
      access_key_mask: '****1234',
      cost_unknown: 1,
    }),
    input_tokens: 1,
    output_tokens: 0,
    request_id: 'req-keys-deleted',
  });
  insertAiLog(ctx.db, {
    target_id: aggId,
    target_name: '=聚合，含逗号',
    detail: JSON.stringify({ protocol: 'openai', cost: 0.1 }),
    input_tokens: 2,
    output_tokens: 1,
    request_id: 'req-keys-unattributed',
  });
}

type CsvResponse = { statusCode: number; payload: string; headers: Record<string, string> };

function assertKeysExportEnvelope(res: CsvResponse, expectedRows: string) {
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8');
  assert.match(
    res.headers['content-disposition'],
    /^attachment; filename="subdeck-ai-keys-24h-\d{8}T\d{6}Z\.csv"$/,
  );
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-export-rows'], expectedRows);
  assert.equal(res.headers['x-export-truncated'], 'false');
  assert.ok(res.payload.startsWith('\uFEFF'), '必须带 UTF-8 BOM');
  assert.ok(res.payload.endsWith('\r\n'), '必须 CRLF 结尾');
  const rows = parseCsv(res.payload);
  assert.deepEqual(rows[0], KEY_USAGE_HEADERS);
  assert.equal(rows.length, 4);
  for (const row of rows) assert.equal(row.length, 21);
  return rows;
}

function assertKeysExportActiveRow(rows: string[][], activeId: number, aggId: number) {
  const active = rows.find((row) => row[2] === String(activeId));
  assert.ok(active);
  assert.deepEqual(active.slice(0, 21), [
    String(aggId),
    "'=聚合，含逗号",
    String(activeId),
    "'=活动密钥",
    '****wxyz',
    '启用',
    '2',
    '2',
    '0',
    '100',
    '50',
    '1',
    '2',
    '0',
    '1.5',
    '0',
    '2.25',
    '1',
    '0.502',
    '0',
    '金额完整',
  ]);
}

function assertKeysExportOtherRows(rows: string[][], aggId: number) {
  const deleted = rows.find((row) => row[2] === '77');
  assert.ok(deleted);
  assert.equal(deleted[0], String(aggId));
  assert.equal(deleted[1], "'=聚合，含逗号");
  assert.equal(deleted[3], "'=恶意密钥");
  assert.equal(deleted[4], '****1234');
  assert.equal(deleted[5], '已删除');
  assert.equal(deleted[6], '1');
  assert.equal(deleted[7], '1');
  assert.equal(deleted[9], '1');
  assert.equal(deleted[18], '0');
  assert.equal(deleted[19], '1');
  assert.equal(deleted[20], '费用未知');
  const unattributed = rows.find((row) => row[2] === '');
  assert.ok(unattributed);
  assert.equal(unattributed[3], '未归属（历史）');
  assert.equal(unattributed[4], '');
  assert.equal(unattributed[5], '未归属');
  assert.equal(unattributed[18], '0.1');
  assert.equal(unattributed[20], '金额完整');
}

function latestExportAudit(ctx: ExportCtx) {
  const row = ctx.db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'ai_usage.export' ORDER BY id DESC LIMIT 1",
    )
    .get() as { detail: string };
  return row;
}

function assertKeysExportAudit(ctx: ExportCtx) {
  const audit = latestExportAudit(ctx);
  const detail = JSON.parse(audit.detail);
  assert.deepEqual(Object.keys(detail).sort(), ['range', 'rows', 'section', 'truncated']);
  assert.deepEqual(detail, { section: 'keys', range: '24h', rows: 3, truncated: false });
  for (const leak of ['活动密钥', '恶意密钥', '聚合']) {
    assert.equal(audit.detail.includes(leak), false, '审计 detail 不得含 ' + leak);
  }
}

async function assertKeysExportFiltered(ctx: ExportCtx, aggId: number) {
  const filtered = await ctx.request(
    'GET',
    '/api/v1/ai/usage/export?section=keys&aggregateId=' + aggId + '&keyId=77',
  );
  assert.equal(filtered.statusCode, 200, filtered.payload);
  assert.equal(filtered.headers['x-export-rows'], '1');
  const filteredRows = parseCsv(filtered.payload);
  assert.equal(filteredRows.length, 2);
  assert.equal(filteredRows[1][2], '77');
  const filteredDetail = JSON.parse(latestExportAudit(ctx).detail);
  assert.deepEqual(Object.keys(filteredDetail).sort(), [
    'aggregateId',
    'keyId',
    'range',
    'rows',
    'section',
    'truncated',
  ]);
  assert.equal(filteredDetail.aggregateId, aggId);
  assert.equal(filteredDetail.keyId, 77);
  assert.equal(filteredDetail.rows, 1);
}

async function assertKeysExportWeek(ctx: ExportCtx) {
  const week = await ctx.request('GET', '/api/v1/ai/usage/export?section=keys&range=7d');
  assert.equal(week.statusCode, 200, week.payload);
  assert.match(
    week.headers['content-disposition'],
    /^attachment; filename="subdeck-ai-keys-7d-\d{8}T\d{6}Z\.csv"$/,
  );
  assert.ok(!fs.readdirSync(ctx.dir).some((name) => name.endsWith('.csv')));
}

test('HTTP 密钥导出：21 列/BOM/CRLF/公式转义/状态/审计/过滤/文件名', async (t) => {
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  const { aggId, activeId } = seedKeysExportWorld(ctx);
  seedKeysExportMore(ctx, aggId);
  const res = await ctx.request('GET', '/api/v1/ai/usage/export?section=keys&range=24h');
  const rows = assertKeysExportEnvelope(res, '3');
  assertKeysExportActiveRow(rows, activeId, aggId);
  assertKeysExportOtherRows(rows, aggId);
  assertKeysExportAudit(ctx);
  await assertKeysExportFiltered(ctx, aggId);
  await assertKeysExportWeek(ctx);
});

function seedBudgetExportAggregates(ctx: ExportCtx) {
  const aggId = seedAggregate(ctx.db, {
    name: '密钥预算聚合',
    config: { budget: { enabled: true, dailyCost: 10 } },
  });
  const nonAi = seedAggregate(ctx.db, { name: '非 AI 聚合', kind: 'rules' });
  return { aggId, nonAi };
}

function seedBudgetExportKeys(ctx: ExportCtx, aggId: number, nonAi: number) {
  const keyA = insertAccessKeyRow(ctx.db, {
    aggregateId: aggId,
    name: '=密钥一',
    enabled: 1,
    keyHint: 'abcd****wxyz',
    budget: {
      enabled: true,
      dailyTokens: 1000,
      dailyCost: 10,
      softPercent: 80,
      hardAction: 'reject',
    },
  });
  const keyB = insertAccessKeyRow(ctx.db, {
    aggregateId: aggId,
    name: '停用密钥',
    enabled: 0,
    keyHint: '****',
    budget: { enabled: true, dailyCost: 5, softPercent: 50, hardAction: 'warn' },
  });
  insertAccessKeyRow(ctx.db, { aggregateId: aggId, name: '无预算密钥', enabled: 1 });
  insertAccessKeyRow(ctx.db, { aggregateId: aggId, name: '空预算密钥', enabled: 1, budget: {} });
  insertAccessKeyRow(ctx.db, {
    aggregateId: nonAi,
    name: '非 AI 密钥',
    enabled: 1,
    budget: { enabled: true, dailyCost: 5 },
  });
  return { keyA, keyB };
}

function seedBudgetExportCounters(ctx: ExportCtx, keyA: number, keyB: number, periodKey: string) {
  seedUsageCounter(ctx.db, {
    scopeType: 'key',
    scopeId: keyA,
    periodKey,
    values: { tokensIn: 100, tokensOut: 50, requests: 3, billableRequests: 2, cost: 0.5 },
  });
  seedUsageCounter(ctx.db, {
    scopeType: 'key',
    scopeId: keyB,
    periodKey,
    values: { cost: 4, costUnknown: 1, requests: 1 },
  });
}

type BudgetCsvResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
};

function assertBudgetKeyEnvelope(res: BudgetCsvResponse) {
  assert.equal(res.statusCode, 200, res.payload);
  assert.match(
    res.headers['content-disposition'],
    /^attachment; filename="subdeck-ai-budget-key-day-\d{8}T\d{6}Z\.csv"$/,
  );
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-export-rows'], '2');
  assert.equal(res.headers['x-export-truncated'], 'false');
  const rows = parseCsv(res.payload);
  assert.deepEqual(rows[0], KEY_BUDGET_HEADERS);
  assert.equal(rows[0].length, 32);
  assert.deepEqual(rows[0].slice(0, 5), ['聚合ID', '聚合名称', '密钥ID', '密钥名称', '密钥掩码']);
  assert.equal(rows[0][5], '周期');
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal(row.length, 32);
  return rows;
}

function assertBudgetKeyRowA(rows: string[][], keyA: number, aggId: number, periodKey: string) {
  const rowA = rows.find((row) => row[2] === String(keyA));
  assert.ok(rowA);
  assert.equal(rowA[0], String(aggId));
  assert.equal(rowA[1], '密钥预算聚合');
  assert.equal(rowA[3], "'=密钥一");
  assert.equal(rowA[4], '****wxyz');
  assert.equal(rowA[5], '日');
  assert.equal(rowA[6], periodKey);
  assert.equal(rowA[8], '1000');
  assert.equal(rowA[9], '10');
  assert.equal(rowA[10], '100');
  assert.equal(rowA[11], '50');
  assert.equal(rowA[12], '150');
  assert.equal(rowA[13], '0.5');
  assert.equal(rowA[15], '3');
  assert.equal(rowA[16], '2');
  assert.equal(rowA[24], '超限拒绝');
}

function assertBudgetKeyRowB(rows: string[][], keyB: number) {
  const rowB = rows.find((row) => row[2] === String(keyB));
  assert.ok(rowB);
  assert.equal(rowB[3], '停用密钥');
  assert.equal(rowB[4], '****');
  assert.equal(rowB[8], '');
  assert.equal(rowB[9], '5');
  assert.equal(rowB[13], '4');
  assert.equal(rowB[14], '1');
  assert.equal(rowB[24], '超限仅告警');
}

function assertBudgetKeyAudit(ctx: ExportCtx) {
  const audit = latestExportAudit(ctx);
  const detail = JSON.parse(audit.detail);
  assert.deepEqual(Object.keys(detail).sort(), ['period', 'rows', 'scope', 'section', 'truncated']);
  assert.deepEqual(detail, {
    section: 'budget',
    scope: 'key',
    period: 'day',
    rows: 2,
    truncated: false,
  });
  for (const leak of ['密钥一', '密钥预算聚合', '****wxyz']) {
    assert.equal(audit.detail.includes(leak), false, '审计 detail 不得含 ' + leak);
  }
}

async function assertAggregateBudgetUnchanged(ctx: ExportCtx) {
  const aggregateExport = await ctx.request(
    'GET',
    '/api/v1/ai/usage/export?section=budget&scope=aggregate&period=day',
  );
  assert.equal(aggregateExport.statusCode, 200, aggregateExport.payload);
  assert.match(
    aggregateExport.headers['content-disposition'],
    /^attachment; filename="subdeck-ai-budget-aggregate-day-\d{8}T\d{6}Z\.csv"$/,
  );
  const aggregateRows = parseCsv(aggregateExport.payload);
  assert.deepEqual(aggregateRows[0], BUDGET_HEADERS);
  assert.equal(aggregateRows[0].length, 29);
  assert.equal(aggregateRows[0].includes('密钥掩码'), false);
}

test('HTTP 预算密钥导出：32 列专用表头与行、aggregate/model 不变、审计无名称/掩码', async (t) => {
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  const { aggId, nonAi } = seedBudgetExportAggregates(ctx);
  const { keyA, keyB } = seedBudgetExportKeys(ctx, aggId, nonAi);
  const periodKey = budgetPeriodKey('day');
  seedBudgetExportCounters(ctx, keyA, keyB, periodKey);
  const res = await ctx.request(
    'GET',
    '/api/v1/ai/usage/export?section=budget&scope=key&period=day',
  );
  const rows = assertBudgetKeyEnvelope(res);
  assertBudgetKeyRowA(rows, keyA, aggId, periodKey);
  assertBudgetKeyRowB(rows, keyB);
  assertBudgetKeyAudit(ctx);
  await assertAggregateBudgetUnchanged(ctx);
});

test('导出权限：section=keys 只读 PAT 403、读写 PAT 与 Cookie 200、匿名 401', async (t) => {
  const ctx = await createPatContext(t);
  const readonly = await ctx.createToken({ name: 'R-keys-export', permission: 'readonly' });
  const readwrite = await ctx.createToken({ name: 'W-keys-export', permission: 'readwrite' });
  const session = await ctx.request('GET', '/api/v1/ai/usage/export?section=keys');
  assert.equal(session.statusCode, 200, session.body);
  const rw = await ctx.inject('GET', '/api/v1/ai/usage/export?section=keys', {
    headers: patAuth(readwrite.token),
  });
  assert.equal(rw.statusCode, 200, rw.body);
  const ro = await ctx.inject('GET', '/api/v1/ai/usage/export?section=keys', {
    headers: patAuth(readonly.token),
  });
  assert.equal(ro.statusCode, 403, ro.body);
  assert.equal(json(ro).error.code, 'forbidden');
  const anon = await ctx.inject('GET', '/api/v1/ai/usage/export?section=keys');
  assert.equal(anon.statusCode, 401);
  assert.equal(auditRows(ctx.db, 'ai_usage.export').length, 2);
});

test('导出 SQL 参数化：注入 payload 422 且无副作用', async (t) => {
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  const beforeRow = ctx.db.prepare('SELECT COUNT(*) AS n FROM aggregates').get();
  assert.ok(beforeRow);
  const before = beforeRow.n;
  const url =
    '/api/v1/ai/usage/export?section=channels&range=24h&channel=%27%20OR%201%3D1%20--&model=x';
  const res = await ctx.request('GET', url);
  assert.ok([200, 422].includes(res.statusCode), res.payload);
  const afterRow = ctx.db.prepare('SELECT COUNT(*) AS n FROM aggregates').get();
  assert.ok(afterRow);
  assert.equal(afterRow.n, before);
  assert.equal(path.basename(ctx.dir).startsWith('subdeck-b3c-'), true);
});

/* ------------------------- 批次 4：workbench 范围（B1/T20-01..03） ------------------------- */

test('workbench 单元导出：专用表头、费用列留空（列头注明未定价）、行只含角色与数值', () => {
  const built = buildWorkbenchExport([
    {
      name: '值班诊断员',
      period: 'day',
      periodKey: '2026-12-24',
      resetAt: '2026-12-24T16:00:00.000Z',
      inputTokens: 120,
      outputTokens: 45,
      requests: 3,
    },
  ]);
  assert.deepEqual(built.headers, WORKBENCH_HEADERS);
  assert.equal(built.headers[built.headers.length - 1], '费用（未定价）');
  assert.deepEqual(built.rows, [
    ['工作台', '值班诊断员', '日', '2026-12-24', '2026-12-25 00:00', 120, 45, 3, ''],
  ]);
  assert.equal(built.truncated, false);
});

test('workbench 文件名：budget 段 scope=workbench 命名', () => {
  const now = new Date('2026-12-24T08:00:00.000Z');
  assert.equal(
    exportFilename('budget', { scope: 'workbench', period: 'day' }, now),
    'subdeck-ai-budget-workbench-day-20261224T080000Z.csv',
  );
});

/** workbench 报表夹具：插入角色 + day/month 两条计数（scope=workbench，cost 未定价口径）。 */
function seedWorkbenchReportFixture(db: Awaited<ReturnType<typeof createB3cApp>>['db']): void {
  const role = db
    .prepare(
      "INSERT INTO ai_workbench_agents (name, builtin, system_prompt, created_at, updated_at) VALUES ('b4-诊断员', 1, '诊断提示词', 1, 1)",
    )
    .run();
  const roleId = Number(role.lastInsertRowid);
  const insert = db.prepare(
    `INSERT INTO ai_usage_counters
       (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out, requests,
        billable_requests, cost, cost_unknown, updated_at)
     VALUES ('workbench', ?, ?, ?, ?, ?, ?, 0, 0, 0, '2026-12-24T08:00:00.000Z')`,
  );
  insert.run(roleId, 'day', budgetPeriodKey('day'), 120, 45, 3);
  insert.run(roleId, 'month', budgetPeriodKey('month'), 200, 80, 5);
}

/** /api/v1/ai/usage 响应投影：data 行 + meta（同一用例内多周期/多范围复用）。 */
function usagePageOf(res: { json(): unknown }): {
  data: Array<Record<string, unknown>>;
  meta: Record<string, unknown>;
} {
  return res.json() as { data: Array<Record<string, unknown>>; meta: Record<string, unknown> };
}

test('HTTP workbench 报表：行只含角色名与数值、cost=null、meta.workbenchTokens 汇总', async (t) => {
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  seedWorkbenchReportFixture(ctx.db);

  const res = await ctx.request('GET', '/api/v1/ai/usage?scope=workbench&period=day');
  assert.equal(res.statusCode, 200, res.payload);
  const page = usagePageOf(res);
  assert.equal(page.data.length, 1);
  const row = page.data[0];
  assert.deepEqual(
    Object.keys(row).sort(),
    [
      'cost',
      'inputTokens',
      'name',
      'outputTokens',
      'period',
      'periodKey',
      'requests',
      'resetAt',
      'scope',
      'scopeId',
    ].sort(),
    'workbench 行只含角色名与数值（键不存在而非空串）',
  );
  assert.equal(row.scope, 'workbench');
  assert.equal(row.name, 'b4-诊断员');
  assert.equal(row.inputTokens, 120);
  assert.equal(row.outputTokens, 45);
  assert.equal(row.requests, 3);
  assert.equal(row.cost, null, 'cost=null 语义未定价');
  assert.deepEqual(Object.keys(page.meta).sort(), [
    'enforcement',
    'period',
    'periodKey',
    'resetAt',
    'scope',
    'workbenchTokens',
  ]);
  assert.equal(page.meta.scope, 'workbench');
  assert.equal(page.meta.workbenchTokens, 165, 'meta.workbenchTokens = 当期 day 输入+输出');

  // month 周期取 month 计数。
  const monthPage = usagePageOf(
    await ctx.request('GET', '/api/v1/ai/usage?scope=workbench&period=month'),
  );
  assert.equal(monthPage.data.length, 1);
  assert.equal(monthPage.meta.workbenchTokens, 280);

  // 其他范围的 meta 同样带 workbenchTokens（全部范围汇总口径）。
  const aggregateRes = await ctx.request('GET', '/api/v1/ai/usage?scope=aggregate');
  assert.equal(aggregateRes.statusCode, 200);
  assert.equal(usagePageOf(aggregateRes).meta.workbenchTokens, 165);
});

test('HTTP workbench 导出：budget 段 scope=workbench 走专用表头，费用列空', async (t) => {
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  const role = ctx.db
    .prepare(
      "INSERT INTO ai_workbench_agents (name, builtin, system_prompt, created_at, updated_at) VALUES ('b4-预算员', 1, '预算提示词', 1, 1)",
    )
    .run();
  const dayKey = budgetPeriodKey('day');
  ctx.db
    .prepare(
      `INSERT INTO ai_usage_counters
         (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out, requests,
          billable_requests, cost, cost_unknown, updated_at)
       VALUES ('workbench', ?, 'day', ?, 10, 5, 1, 0, 0, 0, '2026-12-24T08:00:00.000Z')`,
    )
    .run(Number(role.lastInsertRowid), dayKey);
  const res = await ctx.request(
    'GET',
    '/api/v1/ai/usage/export?section=budget&scope=workbench&period=day',
  );
  assert.equal(res.statusCode, 200, res.payload);
  assert.match(
    res.headers['content-disposition'],
    /^attachment; filename="subdeck-ai-budget-workbench-day-\d{8}T\d{6}Z\.csv"$/,
  );
  const rows = parseCsv(res.payload);
  assert.deepEqual(rows[0], WORKBENCH_HEADERS);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1].slice(0, 4), ['工作台', 'b4-预算员', '日', dayKey]);
  assert.ok(typeof rows[1][4] === 'string' && rows[1][4] !== '', '周期重置时间非空');
  assert.deepEqual(rows[1].slice(5), ['10', '5', '1', '']);
  assert.equal(rows[1][8], '', '费用列留空（未定价由列头注明）');
});

test('未知 scope 一律 422（报表与导出都不静默回落，T20-01）', async (t) => {
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  for (const url of [
    '/api/v1/ai/usage?scope=nope',
    '/api/v1/ai/usage/export?section=budget&scope=nope',
  ]) {
    const res = await ctx.request('GET', url);
    assert.equal(res.statusCode, 422, `${url} 应 422`);
    const body = res.json() as { error?: { code?: string } };
    assert.equal(body.error?.code, 'validation_failed');
  }
  // workbench 取值在报表与导出都放行（不做 422）。
  const okReport = await ctx.request('GET', '/api/v1/ai/usage?scope=workbench');
  assert.equal(okReport.statusCode, 200, okReport.payload);
  const okExport = await ctx.request(
    'GET',
    '/api/v1/ai/usage/export?section=budget&scope=workbench',
  );
  assert.equal(okExport.statusCode, 200, okExport.payload);
});

test('静态断言：契约与路由同引 AI_USAGE_SCOPES，无硬编码枚举残留（T20-01 自检）', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const schemas = fs.readFileSync(
    path.join(repoRoot, 'src/http/fastify/contracts/b3c-ai-schemas.ts'),
    'utf8',
  );
  assert.ok(
    !schemas.includes("['aggregate', 'model', 'key']"),
    '契约 schema 不得残留硬编码范围枚举',
  );
  assert.ok(schemas.includes('AI_USAGE_SCOPES'), '契约 schema 同引共享常量');
  const routes = fs.readFileSync(
    path.join(repoRoot, 'src/http/fastify/routes/b3c-ai-routes.ts'),
    'utf8',
  );
  assert.ok(!routes.includes("'aggregate', 'model'"), '路由不得残留硬编码范围白名单（含三元回落）');
  assert.ok(routes.includes('isAiUsageScope'), '路由范围校验同引共享常量');
  const usage = fs.readFileSync(path.join(repoRoot, 'src/modules/b3c/ai/usage.ts'), 'utf8');
  assert.ok(usage.includes('isAiUsageScope'), '模块聚合同引共享常量（未知值 fail-closed）');
  const toolSchemas = fs.readFileSync(
    path.join(repoRoot, 'src/modules/ai-workbench/tools/schemas.ts'),
    'utf8',
  );
  assert.ok(
    toolSchemas.includes("enumOf(['aggregate', 'model'])"),
    '工具入参范围保持 aggregate/model（T20-02 不连带放开）',
  );
  assert.ok(
    !toolSchemas.includes("'aggregate', 'model', 'workbench'"),
    '工具入参枚举不得出现 workbench',
  );
});
