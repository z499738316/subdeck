/* Web 备份下载：确认、tar.gz 内容、审计与限流。 */
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { closeB3b, createB3bApp } from './helpers/b3b-app.ts';

type HttpResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
  rawPayload?: Buffer;
};
type RequestOptions = { headers?: Record<string, unknown>; body?: unknown };
type B3bAppBase = Awaited<ReturnType<typeof createB3bApp>>;
type Context = Omit<B3bAppBase, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResponse>;
};

function tarEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map();
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte: number) => byte === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const size = Number.parseInt(
      header.subarray(124, 136).toString('ascii').replace(/\0.*$/, ''),
      8,
    );
    offset += 512;
    entries.set(name, buffer.subarray(offset, offset + size));
    offset += Math.ceil(size / 512) * 512;
  }
  return entries;
}

test('备份下载：返回 tar.gz，包含数据库/密钥/清单并写审计', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const res = await ctx.request('POST', '/api/v1/settings/backup/export', {
    body: { confirm: true },
  });
  assert.equal(res.statusCode, 200, res.payload);
  assert.match(res.headers['content-type'], /application\/gzip/);
  assert.match(res.headers['content-disposition'], /attachment; filename="subdeck-backup-/);
  assert.equal(res.headers['cache-control'], 'no-store');

  const raw = gunzipSync(
    Buffer.isBuffer(res.rawPayload) ? res.rawPayload : Buffer.from(res.payload),
  );
  const entries = tarEntries(raw);
  assert.ok(entries.has('subdeck.db'), [...entries.keys()].join(','));
  assert.ok(entries.has('secret.key'));
  assert.ok(entries.has('manifest.json'));
  assert.ok(entries.has('SHA256SUMS'));
  const dbEntry = entries.get('subdeck.db');
  assert.ok(dbEntry, '包内必须有 subdeck.db');
  assert.equal(dbEntry.subarray(0, 16).toString(), 'SQLite format 3\0');
  const keyEntry = entries.get('secret.key');
  assert.ok(keyEntry, '包内必须有 secret.key');
  assert.equal(keyEntry.length, 32);

  const audit = ctx.db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'backup.download' ORDER BY id DESC LIMIT 1",
    )
    .get();
  assert.ok(audit, '下载备份必须写审计');
  assert.ok(!String(audit.detail).includes(ctx.dir), '审计不得记录绝对路径');
});

test('备份下载：必须显式确认，未确认返回 4xx 且不生成备份', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const missing = await ctx.request('POST', '/api/v1/settings/backup/export', { body: {} });
  assert.equal(missing.statusCode, 422, missing.payload);
  const rejected = await ctx.request('POST', '/api/v1/settings/backup/export', {
    body: { confirm: false },
  });
  assert.equal(rejected.statusCode, 400, rejected.payload);
  assert.equal(
    ctx.db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'backup.download'").get()
      ?.n,
    0,
  );
});

test('备份下载：每 IP 每 5 分钟 2 次，超出 429', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  for (let index = 0; index < 2; index += 1) {
    const res = await ctx.request('POST', '/api/v1/settings/backup/export', {
      body: { confirm: true },
    });
    assert.equal(res.statusCode, 200, `第 ${index + 1} 次：${res.payload}`);
  }
  const limited = await ctx.request('POST', '/api/v1/settings/backup/export', {
    body: { confirm: true },
  });
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
});
