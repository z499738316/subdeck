/*
 * B4-AC-06：短链 `GET /install/<id>` 外部冻结契约（真实回环端口 + 真实 SQLite）。
 *
 * 覆盖：一次性/原子消费、405 不消耗、30/min 限流、统一 404、过期/轮换/替换/
 * 删除主机、并发、审计白名单、根路径唯一（旧 /i、/deck/i 404 且不消耗）、
 * DB 只存 SHA-256。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type http from 'node:http';
import { auditRows, closeB4, createB4App } from './helpers/b4-app.ts';
import { seedHost } from './helpers/b4-fixtures.ts';
import { rawRequest } from './helpers/b4-raw-http.ts';

const BASE = 'https://example.test';
const UNKNOWN_ID = 'A'.repeat(32);
const TEXT_404 = 'Not Found';
const TEXT_405 = 'Method Not Allowed';
const TEXT_429 = '请求过于频繁，请稍后重试';

type RawResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  raw: Buffer;
  text: string;
};
type RawRequestOptions = {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
};
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type B4Context = Awaited<ReturnType<typeof createB4App>>;
type AppContext = Omit<B4Context, 'request'> & {
  request: (
    method: string,
    url: string,
    options?: { body?: unknown; headers?: Record<string, string>; contentType?: string },
  ) => Promise<HttpResult>;
};
type SeededHost = { id: number; token: string };
type LinkEnv = {
  context: AppContext;
  host: SeededHost;
  port: number;
  now: () => number;
  advance: (ms: number) => void;
};

function portOf(baseUrl: string): number {
  return Number(new URL(baseUrl).port);
}

// 批次 10j：默认 setup 生成 secret.key；缺失即失败（与直接解引用等价的显式守卫）。
function requireKey(context: AppContext): Buffer {
  assert.ok(context.key, 'secret.key 未生成');
  return context.key;
}

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: AppContext['db'], sql: string, ...params: Array<string | number>) {
  const row = db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

async function setupLinks(t: TestContext): Promise<LinkEnv> {
  let clock = Date.now();
  const context = (await createB4App({ b4Clock: () => clock })) as AppContext;
  t.after(() => closeB4(context));
  const host = seedHost(context.db, requireKey(context), { name: 'link-host' });
  const port = portOf(await context.listen());
  return {
    context,
    host,
    port,
    now: () => clock,
    advance(ms) {
      clock += ms;
    },
  };
}

async function createLinkFor(env: LinkEnv, hostId: number) {
  const res = await env.context.request('POST', `/api/v1/hosts/${hostId}/actions/install-link`, {
    body: { base: BASE },
  });
  assert.equal(res.statusCode, 200, res.payload);
  const data = JSON.parse(res.payload).data;
  return { data, id: data.url.split('/install/')[1] };
}

function createLink(env: LinkEnv) {
  return createLinkFor(env, env.host.id);
}

function seedExtraHost(env: LinkEnv, name: string): SeededHost {
  const token = `hk_${crypto.randomBytes(16).toString('hex')}`;
  return seedHost(env.context.db, requireKey(env.context), { name, token });
}

function assertNotFound(response: RawResponse): void {
  assert.equal(response.status, 404);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['content-length'], String(Buffer.byteLength(TEXT_404)));
  assert.equal(response.text, TEXT_404);
  assert.equal(response.headers.location, undefined);
}

function assertMethodNotAllowed(response: RawResponse, method: string): void {
  assert.equal(response.status, 405);
  assert.equal(response.headers.allow, 'GET');
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['content-length'], String(Buffer.byteLength(TEXT_405)));
  if (method === 'HEAD') assert.equal(response.raw.length, 0);
  else assert.equal(response.text, TEXT_405);
}

function assertRateLimited(response: RawResponse): void {
  assert.equal(response.status, 429);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(String(response.headers['retry-after']), /^\d+$/);
  const retryAfter = Number(response.headers['retry-after']);
  assert.ok(retryAfter >= 1 && retryAfter <= 60, `Retry-After=${retryAfter}`);
  assert.equal(response.text, TEXT_429);
  assert.equal(response.headers['content-length'], String(Buffer.byteLength(TEXT_429)));
}

test('首次 GET 返回脚本（精确头/长度），第二次 404', async (t) => {
  const env = await setupLinks(t);
  const link = await createLink(env);
  assert.match(link.data.url, /^https:\/\/example\.test\/install\/[A-Za-z0-9]{32}$/);
  assert.equal(link.data.expiresAt, new Date(env.now() + 30 * 60_000).toISOString());
  assert.equal(link.data.version, env.context.agentVersion);
  assert.equal(JSON.stringify(link.data).includes(env.host.token), false);

  const first = await rawRequest(env.port, { path: `/install/${link.id}` });
  assert.equal(first.status, 200);
  assert.equal(first.headers['content-type'], 'text/x-shellscript; charset=utf-8');
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.equal(first.headers['x-content-type-options'], 'nosniff');
  assert.equal(first.headers['content-length'], String(first.raw.length));
  assert.equal(first.headers['content-disposition'], undefined);
  assert.ok(first.text.includes(env.host.token));
  assert.ok(first.text.includes(BASE));
  assert.ok(first.text.includes(env.context.agentVersion));
  assert.ok(first.text.endsWith('\n'));

  assertNotFound(await rawRequest(env.port, { path: `/install/${link.id}` }));
});

test('非 GET 方法统一 405 + Allow: GET，且不消耗链接/不计限流', async (t) => {
  const env = await setupLinks(t);
  const link = await createLink(env);
  for (const method of ['HEAD', 'PUT', 'POST', 'PATCH', 'DELETE', 'OPTIONS']) {
    const res = await rawRequest(env.port, {
      method,
      path: `/install/${link.id}`,
      body: method === 'HEAD' ? undefined : 'ignored',
    } as RawRequestOptions);
    assertMethodNotAllowed(res, method);
  }
  for (let index = 0; index < 30; index += 1) {
    const res = await rawRequest(env.port, { method: 'HEAD', path: `/install/${link.id}` });
    assert.equal(res.status, 405);
  }
  assert.equal((await rawRequest(env.port, { path: `/install/${link.id}` })).status, 200);
});

test('每 IP 30/min：第 31 次 429，且在解析/兑换前', async (t) => {
  const env = await setupLinks(t);
  const link = await createLink(env);
  for (let index = 0; index < 30; index += 1) {
    assertNotFound(await rawRequest(env.port, { path: `/install/${UNKNOWN_ID}` }));
  }
  assertRateLimited(await rawRequest(env.port, { path: `/install/${link.id}` }));
  assert.equal(auditRows(env.context.db, 'host.install_link.redeem').length, 0);
});

test('非法/未知 id 统一 404 纯文本、不重定向', async (t) => {
  const env = await setupLinks(t);
  for (const requestPath of [
    '/install/abc',
    `/install/${'x'.repeat(65)}`,
    `/install/${UNKNOWN_ID}`,
  ]) {
    assertNotFound(await rawRequest(env.port, { path: requestPath }));
  }
});

test('token 轮换后旧链接失效并审计 token_mismatch', async (t) => {
  const env = await setupLinks(t);
  const link = await createLink(env);
  const rotated = await env.context.request(
    'POST',
    `/api/v1/hosts/${env.host.id}/actions/rotate-token`,
  );
  assert.equal(rotated.statusCode, 200, rotated.payload);
  assertNotFound(await rawRequest(env.port, { path: `/install/${link.id}` }));
  const audits = auditRows(env.context.db, 'host.install_link.redeem');
  assert.equal(audits.length, 1);
  assert.deepEqual(JSON.parse(audits[0].detail), { result: 'token_mismatch' });
});

test('同主机重新生成删除旧链接；删除主机后链接 404', async (t) => {
  const env = await setupLinks(t);
  const other = seedExtraHost(env, 'other-host');
  const stale = await createLinkFor(env, other.id);
  const fresh = await createLinkFor(env, other.id);
  assertNotFound(await rawRequest(env.port, { path: `/install/${stale.id}` }));
  assert.equal((await rawRequest(env.port, { path: `/install/${fresh.id}` })).status, 200);

  const doomed = seedExtraHost(env, 'doomed-host');
  const doomedLink = await createLinkFor(env, doomed.id);
  const removed = await env.context.request(
    'DELETE',
    `/api/v1/hosts/${doomed.id}?confirmName=doomed-host`,
  );
  assert.equal(removed.statusCode, 204, removed.payload);
  assertNotFound(await rawRequest(env.port, { path: `/install/${doomedLink.id}` }));
});

test('30 分钟后（时钟推进 31 分钟）过期 404 并审计 expired', async (t) => {
  const env = await setupLinks(t);
  const link = await createLink(env);
  env.advance(31 * 60_000);
  assertNotFound(await rawRequest(env.port, { path: `/install/${link.id}` }));
  const audits = auditRows(env.context.db, 'host.install_link.redeem');
  assert.equal(audits.length, 1);
  assert.deepEqual(JSON.parse(audits[0].detail), { result: 'expired' });
});

test('并发两次 GET 恰一个 200、一个 404', async (t) => {
  const env = await setupLinks(t);
  const link = await createLink(env);
  const [left, right] = await Promise.all([
    rawRequest(env.port, { path: `/install/${link.id}` }),
    rawRequest(env.port, { path: `/install/${link.id}` }),
  ]);
  assert.deepEqual([left.status, right.status].sort(), [200, 404]);
  const failed = left.status === 404 ? left : right;
  assertNotFound(failed);
});

test('兑换审计在脚本生成成功之后：host 凭据不可解密时不写 success（C8）', async (t) => {
  const env = await setupLinks(t);
  const link = await createLink(env);
  env.context.db
    .prepare('UPDATE hosts SET token_cipher = ? WHERE id = ?')
    .run('v1:broken-cipher', env.host.id);

  assertNotFound(await rawRequest(env.port, { path: `/install/${link.id}` }));
  assert.equal(auditRows(env.context.db, 'host.install_link.redeem').length, 0);

  assertNotFound(await rawRequest(env.port, { path: `/install/${link.id}` }));
  const rows = auditRows(env.context.db, 'host.install_link.redeem');
  assert.equal(rows.length, 1);
  assert.deepEqual(JSON.parse(rows[0].detail), { result: 'used' });
});

test('审计只写 result（成功附 host target_id），不含 id/token/IP/URL', async (t) => {
  const env = await setupLinks(t);
  const link = await createLink(env);
  const consumed = await rawRequest(env.port, { path: `/install/${link.id}` });
  assert.equal(consumed.status, 200);
  assertNotFound(await rawRequest(env.port, { path: `/install/${link.id}` }));

  const rotating = seedExtraHost(env, 'rotating-host');
  const rotatingLink = await createLinkFor(env, rotating.id);
  await env.context.request('POST', `/api/v1/hosts/${rotating.id}/actions/rotate-token`);
  await rawRequest(env.port, { path: `/install/${rotatingLink.id}` });

  const expiring = seedExtraHost(env, 'expiring-host');
  const expiringLink = await createLinkFor(env, expiring.id);
  env.advance(31 * 60_000);
  await rawRequest(env.port, { path: `/install/${expiringLink.id}` });

  const rows = auditRows(env.context.db, 'host.install_link.redeem');
  assert.deepEqual(
    rows.map((row: { detail: string }) => JSON.parse(row.detail).result),
    ['success', 'used', 'token_mismatch', 'expired'],
  );
  assert.equal(rows[0].target_id, env.host.id);
  for (const row of rows) {
    assert.deepEqual(Object.keys(JSON.parse(row.detail)), ['result']);
    assert.equal(row.target_name, '');
    assert.equal(row.ip, '');
    assert.equal(row.user_agent, '');
    const serialized = JSON.stringify(row);
    assert.equal(serialized.includes(link.id), false);
    assert.equal(serialized.includes(link.id.slice(0, 16)), false);
    assert.equal(serialized.includes(env.host.token), false);
    assert.equal(serialized.includes(BASE), false);
    assert.equal(serialized.includes('curl'), false);
    assert.equal(serialized.includes('127.0.0.1'), false);
  }

  const before = rows.length;
  assertMethodNotAllowed(
    await rawRequest(env.port, { method: 'HEAD', path: `/install/${UNKNOWN_ID}` }),
    'HEAD',
  );
  assertNotFound(await rawRequest(env.port, { path: `/install/${UNKNOWN_ID}` }));
  assert.equal(auditRows(env.context.db, 'host.install_link.redeem').length, before);
});

test('根路径唯一：旧 /i 与 /deck/i 一律 404，且不消耗链接', async (t) => {
  const env = await setupLinks(t);
  const first = await createLink(env);
  for (const legacyPath of [`/i/${first.id}`, `/deck/i/${first.id}`]) {
    const legacy = await rawRequest(env.port, { path: legacyPath });
    assert.equal(legacy.status, 404, legacyPath);
    assert.equal(legacy.headers.location, undefined, legacyPath);
    assert.equal(legacy.text, TEXT_404, legacyPath);
  }
  // 旧路径没有消耗链接：新路径第一次仍能拿到脚本。
  assert.equal((await rawRequest(env.port, { path: `/install/${first.id}` })).status, 200);
  assertNotFound(await rawRequest(env.port, { path: `/install/${first.id}` }));

  const second = await createLink(env);
  assert.equal((await rawRequest(env.port, { path: `/install/${second.id}` })).status, 200);
  assertNotFound(await rawRequest(env.port, { path: `/install/${second.id}` }));

  // 旧路径在任何方法下都不返回 200/405，也不写 Location。
  for (const method of ['HEAD', 'POST']) {
    const res = await rawRequest(env.port, {
      method,
      path: `/i/${UNKNOWN_ID}`,
      body: method === 'HEAD' ? undefined : 'ignored',
    } as RawRequestOptions);
    assert.equal(res.status, 404, method);
    assert.equal(res.headers.location, undefined, method);
  }
});

test('限流只按 /install 计数，旧 /i 不占桶', async (t) => {
  const env = await setupLinks(t);
  for (let index = 0; index < 30; index += 1) {
    const legacy = await rawRequest(env.port, { path: `/i/${UNKNOWN_ID}` });
    assert.equal(legacy.status, 404);
    assert.equal(legacy.headers['retry-after'], undefined);
  }
  // 旧路径 30 次未进入限流器：新路径前 30 次仍是 404，第 31 次才是 429。
  for (let index = 0; index < 30; index += 1) {
    assertNotFound(await rawRequest(env.port, { path: `/install/${UNKNOWN_ID}` }));
  }
  assertRateLimited(await rawRequest(env.port, { path: `/install/${UNKNOWN_ID}` }));
});

test('数据库只存 SHA-256：文件字节不含完整 id/token', async (t) => {
  const env = await setupLinks(t);
  const link = await createLink(env);
  assert.equal((await rawRequest(env.port, { path: `/install/${link.id}` })).status, 200);
  env.context.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const files = fs.readdirSync(env.context.dir).filter((name) => name.startsWith('subdeck.db'));
  assert.ok(files.length >= 1);
  for (const name of files) {
    const bytes = fs.readFileSync(path.join(env.context.dir, name));
    assert.equal(bytes.includes(Buffer.from(link.id)), false, `${name} 含完整短链 id`);
    assert.equal(bytes.includes(Buffer.from(env.host.token)), false, `${name} 含明文 token`);
  }
  const row = requireRow(
    env.context.db,
    'SELECT id_hash, token_hash, host_id FROM host_install_links',
  );
  assert.equal(row.id_hash, crypto.createHash('sha256').update(link.id).digest('hex'));
  assert.equal(row.host_id, env.host.id);
  assert.notEqual(row.id_hash, link.id);
});
