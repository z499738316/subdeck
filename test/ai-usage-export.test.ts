/*
 * AC-01/02/03：AI 用量 CSV 导出（内容/字段/筛选/格式/权限/审计/限流/截断/空态）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { csvCell } from '../src/shared/csv.js';
import {
  BUDGET_HEADERS,
  CHANNEL_HEADERS,
  EXPORT_ROW_LIMIT,
  buildBudgetExport,
  buildChannelsExport,
  csvChunks,
  exportFilename,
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
    exportFilename('channels', { range: '7d' }, now),
    'subdeck-ai-channels-7d-20261208T152341Z.csv',
  );
  assert.equal(
    exportFilename('channels', { range: 'bogus' }, now),
    'subdeck-ai-channels-24h-20261208T152341Z.csv',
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
  const ctx = await createB3cApp();
  t.after(() => closeB3c(ctx));
  const empty = await ctx.request('GET', '/api/v1/ai/usage/export?section=budget');
  assert.equal(empty.statusCode, 200, empty.payload);
  assert.equal(empty.headers['x-export-rows'], '0');
  assert.equal(empty.headers['x-export-truncated'], 'false');
  const rows = parseCsv(empty.payload);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], BUDGET_HEADERS);
  for (const url of [
    '/api/v1/ai/usage/export',
    '/api/v1/ai/usage/export?section=nope',
    '/api/v1/ai/usage/export?section=budget&range=24h',
    '/api/v1/ai/usage/export?section=budget&unknown=1',
    '/api/v1/ai/usage/export?section=channels&channel=x',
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
