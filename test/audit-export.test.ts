/* 操作日志 CSV 导出：筛选、转义、公式注入防护、审计与限流。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { auditRowsToCsv, auditExportFilename } from '../src/modules/logs/audit-export.js';
import { closeB3b, createB3bApp } from './helpers/b3b-app.ts';

function insertAudit(
  db: Awaited<ReturnType<typeof createB3bApp>>['db'],
  overrides: Record<string, string | number> = {},
) {
  const row = {
    created_at: new Date().toISOString(),
    action: 'resource.update',
    target_type: 'resource',
    target_id: 1,
    target_name: 'Fixture 资源',
    detail: JSON.stringify({ field: 'name' }),
    username: 'admin',
    ip: '127.0.0.1',
    user_agent: 'FixtureUA/1.0',
    request_id: 'fixture-request',
    ...overrides,
  };
  db.prepare(
    `INSERT INTO audit_logs
       (created_at, action, target_type, target_id, target_name, detail, username, ip, user_agent, request_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.created_at,
    row.action,
    row.target_type,
    row.target_id,
    row.target_name,
    row.detail,
    row.username,
    row.ip,
    row.user_agent,
    row.request_id,
  );
}

test('CSV 序列化：BOM、表头、公式注入与引号转义', () => {
  const csv = auditRowsToCsv([
    {
      createdAt: '2026-12-07T00:00:00.000Z',
      action: 'resource.update',
      targetType: 'resource',
      targetId: 1,
      targetName: '=HYPERLINK("https://example.test/x")',
      username: 'ad,min',
      ip: '127.0.0.1',
      userAgent: 'UA "quoted"',
      detail: { note: 'line1\nline2' },
    },
  ]);
  assert.ok(csv.startsWith('﻿'));
  assert.match(csv, /时间,操作,对象类型/);
  assert.ok(csv.includes("'=HYPERLINK"), '公式开头必须前置单引号');
  assert.ok(csv.includes('"ad,min"'), '逗号单元格必须加引号');
  assert.ok(csv.includes('"UA ""quoted"""'), '双引号必须成对转义');
  assert.ok(!csv.includes('\r\nline2'), '详情换行必须折叠为空格');
  assert.equal(auditExportFilename(new Date('2026-12-07T00:00:00Z')), 'subdeck-audit-20261207.csv');
});

test('HTTP 导出：按范围/关键词过滤、写审计、不含搜索词', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  insertAudit(ctx.db, { action: 'resource.create', target_name: 'kept-row' });
  insertAudit(ctx.db, {
    action: 'resource.delete',
    target_name: '=cmd|calc',
    detail: JSON.stringify({ dangerous: '=1+1' }),
  });
  insertAudit(ctx.db, {
    action: 'resource.update',
    target_name: 'old-row',
    created_at: new Date(Date.now() - 20 * 24 * 3600 * 1000).toISOString(),
  });

  const res = await ctx.request('GET', '/api/v1/logs/audit/export?range=7d');
  assert.equal(res.statusCode, 200, res.payload);
  assert.match(res.headers['content-type'], /text\/csv/);
  assert.match(res.headers['content-disposition'], /attachment; filename="subdeck-audit-/);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.ok(res.payload.startsWith('﻿'));
  assert.ok(res.payload.includes('kept-row'));
  assert.ok(!res.payload.includes('old-row'), '范围外记录不得导出');
  assert.ok(res.payload.includes("'=cmd|calc"), '对象名公式必须转义');

  const filtered = await ctx.request('GET', '/api/v1/logs/audit/export?range=7d&q=kept-row');
  assert.equal(filtered.statusCode, 200);
  assert.ok(filtered.payload.includes('kept-row'));
  assert.ok(!filtered.payload.includes('=cmd|calc'), '关键词过滤必须生效');

  const audit = ctx.db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'audit.export' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(audit, '导出必须写审计');
  assert.ok(!String(audit.detail).includes('kept-row'), '审计不得记录搜索词');
});

test('HTTP 导出：未截断设置 X-Export-Truncated=false 与 X-Export-Rows=实际行数', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  ctx.db.exec('DELETE FROM audit_logs');
  const now = Date.now();
  insertAudit(ctx.db, {
    action: 'resource.update',
    target_name: 'fixture-row-one',
    created_at: new Date(now - 1000).toISOString(),
  });
  insertAudit(ctx.db, {
    action: 'resource.create',
    target_name: 'fixture-row-two',
    created_at: new Date(now - 2000).toISOString(),
  });
  insertAudit(ctx.db, {
    action: 'resource.delete',
    target_name: 'fixture-row-three',
    created_at: new Date(now - 3000).toISOString(),
  });

  const res = await ctx.request('GET', '/api/v1/logs/audit/export?range=7d&q=fixture');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['x-export-truncated'], 'false');
  assert.equal(res.headers['x-export-rows'], '3');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.headers['content-type'], /text\/csv/);
  assert.match(res.headers['content-disposition'], /attachment; filename="subdeck-audit-/);
  const lines = res.payload.split('\r\n');
  assert.equal(lines.length, 5, 'BOM+表头 + 3 数据行 + 尾空');
  assert.match(lines[0], /时间,操作,对象类型,对象ID,对象名称,操作人,IP,浏览器,详情/);
  assert.ok(lines[1].includes('fixture-row-one'), '按时间倒序第一行应为最新');
  assert.ok(lines[2].includes('fixture-row-two'));
  assert.ok(lines[3].includes('fixture-row-three'));
  assert.equal(lines[4], '');

  const audit = ctx.db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'audit.export' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(audit, '导出必须写审计');
  const detail = JSON.parse(String(audit.detail)) as Record<string, unknown>;
  assert.equal(detail.range, '7d');
  assert.equal(detail.rows, 3);
  assert.equal(detail.truncated, false);
  assert.ok(!String(audit.detail).includes('fixture'), '审计不得记录搜索词');
});

test('HTTP 导出：超过 10,000 行截断，头与 CSV/审计一致且无搜索词泄漏', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  ctx.db.exec('DELETE FROM audit_logs');
  const base = Date.now();
  const insert = ctx.db.prepare(
    `INSERT INTO audit_logs
       (created_at, action, target_type, target_id, target_name, detail, username, ip, user_agent, request_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  ctx.db.exec('BEGIN');
  try {
    for (let index = 0; index < 10_001; index += 1) {
      insert.run(
        new Date(base - index * 1000).toISOString(),
        'resource.update',
        'resource',
        index,
        `fixture-row-${String(index).padStart(5, '0')}`,
        '{}',
        'admin',
        '127.0.0.1',
        'FixtureUA/1.0',
        `fixture-req-${index}`,
      );
    }
    ctx.db.exec('COMMIT');
  } catch (error) {
    ctx.db.exec('ROLLBACK');
    throw error;
  }

  const res = await ctx.request('GET', '/api/v1/logs/audit/export?range=7d&q=fixture');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['x-export-truncated'], 'true');
  assert.equal(res.headers['x-export-rows'], '10000');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.headers['content-type'], /text\/csv/);
  assert.match(res.headers['content-disposition'], /attachment; filename="subdeck-audit-/);
  const lines = res.payload.split('\r\n');
  assert.equal(lines.length, 10_002, 'BOM+表头 + 10,000 数据行 + 尾空');
  assert.match(lines[0], /时间,操作,对象类型,对象ID,对象名称,操作人,IP,浏览器,详情/);
  assert.ok(lines[1].includes('fixture-row-00000'), '按时间倒序第一行应为最新');
  assert.ok(lines[10_000].includes('fixture-row-09999'), '最后一行应为第 10,000 条');
  assert.ok(!res.payload.includes('fixture-row-10000'), '最旧且超出上限的行不得导出');
  assert.ok(!res.payload.includes('fixture-req-10000'));

  const audit = ctx.db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'audit.export' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(audit, '导出必须写审计');
  const detail = JSON.parse(String(audit.detail)) as Record<string, unknown>;
  assert.equal(detail.range, '7d');
  assert.equal(detail.rows, 10_000);
  assert.equal(detail.truncated, true);
  assert.ok(!String(audit.detail).includes('fixture'), '审计不得记录搜索词');
});

test('HTTP 导出：错误响应不设置导出元数据头，成功响应保留限流与文件头', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  const invalid = await ctx.request('GET', '/api/v1/logs/audit/export?range=bad');
  assert.ok(invalid.statusCode >= 400, `非法范围应拒绝：${invalid.statusCode}`);
  assert.equal(invalid.headers['x-export-rows'], undefined);
  assert.equal(invalid.headers['x-export-truncated'], undefined);

  const unauthorized = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/logs/audit/export',
  });
  assert.ok(
    [401, 403].includes(unauthorized.statusCode),
    `未登录应拒绝：${unauthorized.statusCode}`,
  );
  assert.equal(unauthorized.headers['x-export-rows'], undefined);
  assert.equal(unauthorized.headers['x-export-truncated'], undefined);
});

test('HTTP 导出：每 IP 每分钟 6 次，超出返回 429', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  for (let index = 0; index < 6; index += 1) {
    const res = await ctx.request('GET', '/api/v1/logs/audit/export');
    assert.equal(res.statusCode, 200, `第 ${index + 1} 次`);
    assert.equal(res.headers['x-export-truncated'], 'false');
    assert.equal(typeof res.headers['x-export-rows'], 'string');
  }
  const limited = await ctx.request('GET', '/api/v1/logs/audit/export');
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  assert.equal(limited.headers['x-export-rows'], undefined);
  assert.equal(limited.headers['x-export-truncated'], undefined);
});
