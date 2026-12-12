/* 操作日志 CSV 导出：筛选、转义、公式注入防护、审计与限流。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { auditRowsToCsv, auditExportFilename } from '../src/modules/logs/audit-export.js';
import { closeB3b, createB3bApp } from './helpers/b3b-app.js';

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

test('HTTP 导出：每 IP 每分钟 6 次，超出返回 429', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  for (let index = 0; index < 6; index += 1) {
    const res = await ctx.request('GET', '/api/v1/logs/audit/export');
    assert.equal(res.statusCode, 200, `第 ${index + 1} 次`);
  }
  const limited = await ctx.request('GET', '/api/v1/logs/audit/export');
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
});
