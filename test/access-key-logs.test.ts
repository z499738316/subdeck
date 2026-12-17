// 访问日志按密钥维度：字段、筛选参数、meta.accessKeys 与旧行兼容。
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';

const NOW = new Date().toISOString();

function insertLog(
  context: Awaited<ReturnType<typeof createB3bApp>>,
  detail: Record<string, unknown>,
) {
  context.db
    .prepare(
      `INSERT INTO access_logs
        (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
         status, bytes, duration_ms, ip, user_agent, detail, request_id)
       VALUES (?, 'rules', 'aggregate', 1, 'AK 日志聚合', 'ak-log', 'list', 'GET', '/rules/proxy/ak-log',
               200, 10, 5, '127.0.0.1', 'test', ?, ?)`,
    )
    .run(NOW, JSON.stringify(detail), `req-${Math.random().toString(36).slice(2)}`);
}

test('LOG-01 accessKeyId 筛选、meta.accessKeys 与旧行降级', async (t) => {
  const context = await createB3bApp();
  t.after(() => closeB3b(context));
  insertLog(context, { access_key_id: 7, access_key_name: '手机' });
  insertLog(context, { access_key_id: 8, access_key_name: '电视' });
  insertLog(context, {});

  const filtered = await context.request('GET', '/api/v1/logs/access?accessKeyId=7&pageSize=20');
  assert.equal(filtered.statusCode, 200, filtered.payload);
  const body = json(filtered);
  assert.equal(body.data.length, 1);
  assert.equal(body.data[0].accessKeyId, 7);
  assert.equal(body.data[0].accessKeyName, '手机');
  const options = body.meta.accessKeys;
  assert.deepEqual(
    options
      .map((item: { id: number }) => item.id)
      .sort((left: number, right: number) => left - right),
    [7, 8],
    '下拉选项不受 accessKeyId 过滤影响',
  );
  assert.equal(options.find((item: { id: number; name: string }) => item.id === 8).name, '电视');
  assert.equal(
    options.find((item: { id: number; aggregateName: string }) => item.id === 8).aggregateName,
    'AK 日志聚合',
  );

  const all = json(await context.request('GET', '/api/v1/logs/access?pageSize=20'));
  assert.equal(all.data.length, 3);
  const old = all.data.find(
    (item: { detail?: { access_key_id?: unknown } }) => !item.detail?.access_key_id,
  );
  assert.equal(old.accessKeyId, null);
  assert.equal(old.accessKeyName, '');
  assert.equal(old.accessKeyMask, '');
  for (const item of all.data) assert.equal(item.accessKeyMask, '');

  const byName = await context.request(
    'GET',
    `/api/v1/logs/access?q=${encodeURIComponent('手机')}&pageSize=20`,
  );
  assert.equal(json(byName).data.length, 1, 'q 可搜索 detail 中的密钥名称');

  const invalid = await context.request('GET', '/api/v1/logs/access?accessKeyId=abc');
  assert.equal(invalid.statusCode, 422, invalid.payload);

  const payload = JSON.stringify(all);
  assert.equal(payload.includes('sk-'), false);
  assert.equal(payload.includes('****'), false);
});

test('LOG-02 列表返回 accessKeyMask 并剥离 attribution，保留其他 detail', async (t) => {
  const context = await createB3bApp();
  t.after(() => closeB3b(context));
  const info = context.db
    .prepare(
      `INSERT INTO access_logs
        (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
         status, bytes, duration_ms, ip, user_agent, detail, request_id)
       VALUES (?, 'ai', 'aggregate', 3, 'AI 归因聚合', 'attr-log', '/v1/messages', 'POST',
               '/ai/attr-log/v1/messages', 502, 10, 5, '127.0.0.1', 'test', ?, 'req-attr-list')`,
    )
    .run(
      NOW,
      JSON.stringify({
        access_key_id: 9,
        access_key_name: '新设备',
        access_key_mask: '****wxyz',
        other: 'keep',
        attribution: { v: 1, rt: 1, fo: 0, ec: 'upstream_unavailable', c: [], a: [], f: [] },
      }),
    );
  const id = Number(info.lastInsertRowid);
  const res = await context.request('GET', '/api/v1/logs/access?accessKeyId=9&kind=ai');
  assert.equal(res.statusCode, 200, res.payload);
  const body = json(res);
  assert.equal(body.data.length, 1);
  assert.equal(body.data[0].id, id);
  assert.equal(body.data[0].accessKeyId, 9);
  assert.equal(body.data[0].accessKeyName, '新设备');
  assert.equal(body.data[0].accessKeyMask, '****wxyz');
  assert.equal(body.data[0].detail.access_key_mask, '****wxyz');
  assert.equal(body.data[0].detail.other, 'keep');
  assert.equal(Object.hasOwn(body.data[0].detail, 'attribution'), false);
  assert.equal(res.payload.includes('"attribution"'), false);
});
