/* 会话持久化：auth_sessions 存 token 哈希；进程重启后 Cookie 仍有效。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { createDbSessions } from '../src/modules/auth/core/session-store.js';
import { createAuthService } from '../src/modules/auth/core/service.js';
import { setupAdmin, sessionCookie } from './helpers/b3b-app.ts';

type TempCleanupContext = { after: (fn: () => void) => void };
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type InjectResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  inject: (options: InjectOptions) => Promise<InjectResponse>;
};

function makeDir(t: TempCleanupContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-session-'));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('重启后会话仍有效：同一 DATA_DIR 重建 app，旧 Cookie 继续通过 /auth/me', async (t) => {
  const dir = makeDir(t);
  generateSecretKey(path.join(dir, 'secret.key'));
  const first = initDb({ dataDir: dir });
  const app1 = await buildApp({ db: first.db, dataDir: dir });
  const { cookie } = await setupAdmin(app1);
  const hash = first.db.prepare('SELECT token_hash FROM auth_sessions LIMIT 1').get()
    ?.token_hash as string;
  assert.ok(hash, '登录后必须写 auth_sessions');
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.ok(!cookie.includes(hash), '数据库不得保存明文 token');
  await app1.close?.();
  first.db.close();

  const second = initDb({ dataDir: dir });
  t.after(() => second.db.close());
  const app2 = (await buildApp({ db: second.db, dataDir: dir })) as InjectedApp;
  t.after(() => app2.close?.());
  const me = await app2.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: { cookie },
  });
  assert.equal(me.statusCode, 200, me.payload);
  assert.equal(JSON.parse(me.payload).data.authenticated, true, '重启后会话必须仍有效');
  const logout = await app2.inject({
    method: 'POST',
    url: '/api/v1/auth/logout',
    headers: { cookie },
  });
  assert.equal(logout.statusCode, 204);
  const after = await app2.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: { cookie },
  });
  assert.equal(after.statusCode, 200);
  assert.equal(JSON.parse(after.payload).data.authenticated, false, '登出后旧 Cookie 必须失效');
});

test('createDbSessions：滑动续期节流、过期清理与 destroyAll', (t) => {
  const dir = makeDir(t);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => db.close());
  let nowMs = Date.parse('2026-12-07T00:00:00.000Z');
  const store = createDbSessions({
    db,
    now: () => nowMs,
    randomToken: () => 'fixture-session-token',
    getUsername: () => 'admin',
  });
  const token = store.create();
  assert.equal(token, 'fixture-session-token');
  const firstSeenRow = db.prepare('SELECT last_seen_at FROM auth_sessions').get();
  assert.ok(firstSeenRow);
  const firstSeen = firstSeenRow.last_seen_at;

  nowMs += 30_000;
  assert.ok(store.get(token), '未过期会话应命中');
  const unchangedRow = db.prepare('SELECT last_seen_at FROM auth_sessions').get();
  assert.ok(unchangedRow);
  assert.equal(unchangedRow.last_seen_at, firstSeen, '60 秒内不得重复写 last_seen_at');
  nowMs += 40_000;
  store.get(token);
  const renewedRow = db.prepare('SELECT last_seen_at FROM auth_sessions').get();
  assert.ok(renewedRow);
  assert.notEqual(renewedRow.last_seen_at, firstSeen, '超过 60 秒应滑动续期');

  nowMs += 8 * 24 * 3600 * 1000;
  assert.equal(store.get(token), null, '过期会话必须拒绝');
  const expiredRow = db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get();
  assert.ok(expiredRow);
  assert.equal(expiredRow.n, 0);

  store.create();
  store.destroyAll();
  const destroyedRow = db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get();
  assert.ok(destroyedRow);
  assert.equal(destroyedRow.n, 0);
});

test('ADMIN_PASSWORD 变更重置密码时销毁既有持久化会话，密码未变则保留', async (t) => {
  const dir = makeDir(t);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => db.close());
  const values = new Map<string, string>();
  const settings = {
    get: (key: string) => values.get(key) ?? '',
    set: (key: string, value: string) => void values.set(key, value),
  };
  const first = createAuthService({ settings, db, env: { ADMIN_PASSWORD: 'old-pass-123' } });
  await first.ensureAdminPassword();
  const token = first.createSession();
  assert.ok(first.getSession(token), '初始会话有效');

  const same = createAuthService({ settings, db, env: { ADMIN_PASSWORD: 'old-pass-123' } });
  await same.ensureAdminPassword();
  assert.ok(same.getSession(token), '密码未变更的启动不得清除会话');

  const legacyPasswordFile = path.join(dir, 'admin-password.txt');
  fs.writeFileSync(legacyPasswordFile, 'old-pass-123\n', { mode: 0o600 });
  const changed = createAuthService({
    settings,
    db,
    dataDir: dir,
    env: { ADMIN_PASSWORD: 'new-pass-456' },
  });
  await changed.ensureAdminPassword();
  assert.equal(changed.getSession(token), null, 'ADMIN_PASSWORD 重置密码后旧会话必须失效');
  const remaining = db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get() as { n: number };
  assert.equal(remaining.n, 0, 'auth_sessions 必须清空');
  assert.equal(fs.existsSync(legacyPasswordFile), false, '重置密码时清理旧版 admin-password.txt');
  assert.equal(await changed.verifyAdminPassword('new-pass-456'), true, '新密码生效');
});

test('会话 Cookie 常量与登录响应保持一致', async (t) => {
  const dir = makeDir(t);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => db.close());
  const app = (await buildApp({ db, dataDir: dir })) as InjectedApp;
  t.after(() => app.close?.());
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(res.statusCode, 201);
  assert.match(sessionCookie(res), /^cd_session=/);
  const sessionCount = db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get();
  assert.ok(sessionCount);
  assert.equal(sessionCount.n, 1);
});
