/*
 * S4-19 C1 auth 核心安全矩阵（AC-01）：登录速率/锁定/pending/abandon、会话 TTL 与销毁、
 * 管理员初始化/ADMIN_PASSWORD/改密、用户名与凭据校验、根门面与 modules/auth/session.js
 * 共享同一 sessions/attempts 单例。只经 base 公共入口 src/auth.js、src/modules/auth/session.js、
 * src/db.js；临时 DATA_DIR、合成凭据；密码/token 不进断言失败消息（布尔断言 + case id）。
 *
 * 顺序约定：首个用例必须在 src/auth.js 首次 import 前 enable mock timers，
 * 以捕获模块级 60s 清理 interval（t.mock.timers）；后续用例复用同一模块实例。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s419-auth-core-'), { mode: 0o700 });
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
const previousAdminPassword = process.env.ADMIN_PASSWORD;
process.env.ADMIN_PASSWORD = '';
delete process.env.COOKIE_DOMAIN;

let authModule = null;
let sessionModule = null;

async function loadAuth() {
  authModule ??= await import('../src/auth.js');
  return authModule;
}

async function loadSession() {
  sessionModule ??= await import('../src/modules/auth/session.js');
  return sessionModule;
}

test.after(async () => {
  try {
    authModule?.destroyAllSessions();
  } catch {
    /* module not loaded */
  }
  try {
    const { db } = await import('../src/db.js');
    db.close();
  } catch {
    /* already closed */
  }
  if (previousAdminPassword === undefined) delete process.env.ADMIN_PASSWORD;
  else process.env.ADMIN_PASSWORD = previousAdminPassword;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('AUTH-INTERVAL-01 60s 清理 interval：过期会话清除、attempts 15min TTL 裁剪', async (t) => {
  const START = Date.parse('2026-11-21T08:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: START });
  const auth = await loadAuth();
  try {
    const ip = '203.0.113.10';
    assert.equal(auth.beginLoginAttempt(ip), true, 'AUTH-INTERVAL-01 begin');
    auth.finishLoginAttempt(ip, false);

    const token = auth.createSession();
    // 推进 7 天 + 一个 interval 周期：interval 以 mocked now 执行清理。
    t.mock.timers.tick(7 * 24 * 3600 * 1000 + 60_000);
    assert.equal(auth.getSession(token), null, 'AUTH-INTERVAL-01 会话过期清除');

    // attempts 裁剪：失败记录（count=1）超过 15min 观察期被 interval 删除；
    // 若未删除，count 累计到 6 会锁定，第 6 次 begin 应为 false。
    for (let index = 0; index < 5; index += 1) {
      assert.equal(auth.beginLoginAttempt(ip), true, `AUTH-INTERVAL-01 fail-${index + 1}`);
      auth.finishLoginAttempt(ip, false);
    }
    assert.equal(
      auth.beginLoginAttempt(ip),
      true,
      'AUTH-INTERVAL-01 旧记录已裁剪，第 6 次失败不触发锁定',
    );
    auth.abandonLoginAttempt(ip);
    auth.clearLoginFailures(ip);
  } finally {
    t.mock.timers.reset();
  }
});

test('AUTH-RATE-01 同 IP 6 次上限、失败锁定 60s 与解锁边界', async (t) => {
  const auth = await loadAuth();
  const ip = '203.0.113.11';
  const START = Date.parse('2026-11-21T09:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: START });
  try {
    for (let index = 0; index < 6; index += 1) {
      assert.equal(auth.beginLoginAttempt(ip), true, `AUTH-RATE-01 begin-${index + 1}`);
    }
    assert.equal(auth.beginLoginAttempt(ip), false, 'AUTH-RATE-01 第 7 个并发占位被拒绝');
    for (let index = 0; index < 6; index += 1) auth.abandonLoginAttempt(ip);

    // 6 次失败恰好锁定；锁定期间 begin 拒绝。
    for (let index = 0; index < 6; index += 1) {
      assert.equal(auth.beginLoginAttempt(ip), true, `AUTH-RATE-01 fail-begin-${index + 1}`);
      auth.finishLoginAttempt(ip, false);
    }
    assert.equal(auth.beginLoginAttempt(ip), false, 'AUTH-RATE-01 累计 6 次失败后锁定');

    t.mock.timers.tick(59_999);
    assert.equal(auth.beginLoginAttempt(ip), false, 'AUTH-RATE-01 锁定 59_999ms 仍拒绝');
    auth.abandonLoginAttempt(ip);
    t.mock.timers.tick(1);
    assert.equal(
      auth.beginLoginAttempt(ip),
      true,
      'AUTH-RATE-01 锁定 60_000ms 整（until > now 不成立）解锁',
    );
    auth.abandonLoginAttempt(ip);
    auth.clearLoginFailures(ip);
    // finishLoginAttempt 对不存在的记录是 no-op，不抛错。
    auth.finishLoginAttempt('203.0.113.199', false);
  } finally {
    t.mock.timers.reset();
  }
});

test('AUTH-RATE-02 失败计数只按 finish 累积，成功清零，abandon 只释放占位', async () => {
  const auth = await loadAuth();
  const ip = '203.0.113.12';
  auth.clearLoginFailures(ip);

  for (let index = 0; index < 4; index += 1) {
    assert.equal(auth.beginLoginAttempt(ip), true, `AUTH-RATE-02 fail-${index + 1}`);
    auth.finishLoginAttempt(ip, false);
  }
  for (let index = 0; index < 2; index += 1) {
    assert.equal(auth.beginLoginAttempt(ip), true, `AUTH-RATE-02 pend-${index + 1}`);
    auth.abandonLoginAttempt(ip);
  }
  // 失败 4 次 + 释放 2 个占位后，只剩 2 个并发名额。
  assert.equal(auth.beginLoginAttempt(ip), true, 'AUTH-RATE-02 slot-1');
  assert.equal(auth.beginLoginAttempt(ip), true, 'AUTH-RATE-02 slot-2');
  assert.equal(auth.beginLoginAttempt(ip), false, 'AUTH-RATE-02 失败 4 次后只允许再并发 2 次');
  auth.finishLoginAttempt(ip, false);
  auth.finishLoginAttempt(ip, false);
  assert.equal(auth.beginLoginAttempt(ip), false, 'AUTH-RATE-02 累计 6 次失败后锁定');
  auth.clearLoginFailures(ip);

  // 成功登录清零：失败 5 次后成功一次，再连续 6 次 begin 仍可用。
  for (let index = 0; index < 5; index += 1) {
    assert.equal(auth.beginLoginAttempt(ip), true, `AUTH-RATE-02 pre-${index + 1}`);
    auth.finishLoginAttempt(ip, false);
  }
  assert.equal(auth.beginLoginAttempt(ip), true, 'AUTH-RATE-02 success-begin');
  auth.finishLoginAttempt(ip, true);
  for (let index = 0; index < 6; index += 1) {
    assert.equal(auth.beginLoginAttempt(ip), true, `AUTH-RATE-02 post-${index + 1}`);
  }
  assert.equal(auth.beginLoginAttempt(ip), false, 'AUTH-RATE-02 成功后仍受 6 并发上限约束');
  for (let index = 0; index < 6; index += 1) auth.abandonLoginAttempt(ip);

  // clearLoginFailures 在 pending>0 时只清 count/until、保留记录：
  // 持有 1 个占位时再失败 5 次，第 6 个 begin 被 6 并发上限（count+pending）拒绝。
  assert.equal(auth.beginLoginAttempt(ip), true, 'AUTH-RATE-02 hold-pending');
  auth.clearLoginFailures(ip);
  for (let index = 0; index < 5; index += 1) {
    assert.equal(auth.beginLoginAttempt(ip), true, `AUTH-RATE-02 clear-${index + 1}`);
    auth.finishLoginAttempt(ip, false);
  }
  assert.equal(
    auth.beginLoginAttempt(ip),
    false,
    'AUTH-RATE-02 clear 只清计数：count=5 + 持有占位 1 触发 6 并发上限',
  );
  // 释放占位后未锁定（count 未达 6），再失败一次才真正锁定。
  auth.abandonLoginAttempt(ip);
  assert.equal(auth.beginLoginAttempt(ip), true, 'AUTH-RATE-02 释放占位后未锁定');
  auth.finishLoginAttempt(ip, false);
  assert.equal(auth.beginLoginAttempt(ip), false, 'AUTH-RATE-02 清零后重新累计到 6 次失败锁定');
  auth.clearLoginFailures(ip);
});

test('AUTH-INIT-01 空库未初始化横幅：ensureAdminPassword 逐行提示首部署', async () => {
  const auth = await loadAuth();
  assert.equal(auth.isInitialized(), false, 'AUTH-INIT-01 空库未初始化');
  const lines = [];
  await auth.ensureAdminPassword((line) => lines.push(line));
  assert.deepEqual(lines, [
    '========================================================',
    '  首次部署尚未设置管理员账号',
    '  请打开 Sub-Deck 页面，按页面提示设置账号和密码。',
    '  也可以通过 ADMIN_PASSWORD 环境变量指定初始密码。',
    '========================================================',
  ]);
});

test('AUTH-INIT-02 initializeAdmin 并发恰一次成功，二次调用拒绝', async () => {
  const auth = await loadAuth();
  const username = 's419admin';
  const password = 's419-password-init-01';
  const first = auth.initializeAdmin(username, password);
  const second = await auth.initializeAdmin('s419other', 's419-password-init-02');
  assert.equal(second, false, 'AUTH-INIT-02 并发第二次初始化失败');
  assert.equal(await first, true, 'AUTH-INIT-02 并发第一次初始化成功');
  assert.equal(await auth.initializeAdmin('s419third', 's419-password-init-03'), false);
  assert.equal(auth.isInitialized(), true, 'AUTH-INIT-02 初始化后 isInitialized');
  assert.equal(auth.getAdminUsername(), username, 'AUTH-INIT-02 用户名写入');
  assert.equal(
    await auth.verifyAdminCredentials(username, password),
    true,
    'AUTH-INIT-02 初始化后凭据可用',
  );
});

test('AUTH-ENVPW-01 ADMIN_PASSWORD 启动同步：无 hash/不同 hash 覆盖并提示，相同不提示', async () => {
  const auth = await loadAuth();
  const secondPassword = 's419-password-env-b';
  try {
    process.env.ADMIN_PASSWORD = secondPassword;
    const lines = [];
    await auth.ensureAdminPassword((line) => lines.push(line));
    assert.deepEqual(lines, ['[auth] 管理员密码已同步为 ADMIN_PASSWORD 环境变量的值']);
    assert.equal(
      await auth.verifyAdminPassword(secondPassword),
      true,
      'AUTH-ENVPW-01 环境变量密码生效',
    );

    // 与当前 hash 相同：不覆盖、不提示。
    const again = [];
    await auth.ensureAdminPassword((line) => again.push(line));
    assert.deepEqual(again, [], 'AUTH-ENVPW-01 相同密码不重复同步');
  } finally {
    if (previousAdminPassword === undefined) process.env.ADMIN_PASSWORD = '';
    else process.env.ADMIN_PASSWORD = previousAdminPassword;
  }
  // 初始化密码（AUTH-INIT-02）已被环境变量覆盖，此处不再回验旧值。
});

test('AUTH-ENVPW-02 ADMIN_PASSWORD 为空时不走环境变量路径', async () => {
  const auth = await loadAuth();
  try {
    process.env.ADMIN_PASSWORD = '';
    const lines = [];
    await auth.ensureAdminPassword((line) => lines.push(line));
    assert.deepEqual(lines, [], 'AUTH-ENVPW-02 已初始化且环境变量为空时无输出');
  } finally {
    if (previousAdminPassword === undefined) process.env.ADMIN_PASSWORD = '';
    else process.env.ADMIN_PASSWORD = previousAdminPassword;
  }
});

test('AUTH-SESS-01 randomToken 形状、未知/空 token、过期清除、滑动续期、销毁', async (t) => {
  const auth = await loadAuth();
  const START = Date.parse('2026-11-21T10:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: START });
  try {
    const tokenA = auth.createSession();
    const tokenB = auth.createSession();
    // randomToken(32) 的 base64url 形状（43 字符），两次生成不同；值不进断言消息。
    assert.match(tokenA, /^[A-Za-z0-9_-]{43}$/, 'AUTH-SESS-01 token 形状');
    assert.equal(tokenA === tokenB, false, 'AUTH-SESS-01 token 两次不同');
    assert.equal(auth.getSession(''), null, 'AUTH-SESS-01 空 token');
    assert.equal(auth.getSession('s419-unknown-token'), null, 'AUTH-SESS-01 未知 token');

    // 滑动续期：每次读取都把过期时间续到 +7 天，累计存活 26.4 天；
    // 无滑动（只创建不读取）的 tokenB 在 7 天 + 1ms 处过期，且再读仍为 null。
    t.mock.timers.tick(6 * 24 * 3600 * 1000);
    assert.notEqual(auth.getSession(tokenA), null, 'AUTH-SESS-01 续期读取 1（6 天）');
    t.mock.timers.tick(6.5 * 24 * 3600 * 1000);
    assert.notEqual(auth.getSession(tokenA), null, 'AUTH-SESS-01 续期读取 2（累计 12.5 天）');
    t.mock.timers.tick(6.9 * 24 * 3600 * 1000);
    assert.notEqual(auth.getSession(tokenA), null, 'AUTH-SESS-01 续期读取 3（累计 19.4 天）');
    t.mock.timers.tick(7 * 24 * 3600 * 1000 + 1);
    assert.equal(auth.getSession(tokenA), null, 'AUTH-SESS-01 累计 26.4 天后过期');
    assert.equal(auth.getSession(tokenB), null, 'AUTH-SESS-01 从未续期的会话 7 天过期');
    assert.equal(auth.getSession(tokenB), null, 'AUTH-SESS-01 过期后再读仍 null');

    // 销毁单会话与全部会话。
    const tokenC = auth.createSession();
    const tokenD = auth.createSession();
    auth.destroySession(tokenC);
    assert.equal(auth.getSession(tokenC), null, 'AUTH-SESS-01 单会话销毁');
    assert.notEqual(auth.getSession(tokenD), null, 'AUTH-SESS-01 其他会话保留');
    auth.destroyAllSessions();
    assert.equal(auth.getSession(tokenD), null, 'AUTH-SESS-01 全部会话销毁');
  } finally {
    t.mock.timers.reset();
    authModule.destroyAllSessions();
  }
});

test('AUTH-SETPW-01 setAdminPassword：全部会话失效并删除 admin-password.txt', async () => {
  const auth = await loadAuth();
  const sentinel = path.join(dataDir, 'admin-password.txt');
  fs.writeFileSync(sentinel, 's419-password-file-01\n', { mode: 0o600 });
  const currentPassword = 's419-password-env-b';
  const nextPassword = 's419-password-next-01';
  assert.equal(
    await auth.verifyAdminPassword(currentPassword),
    true,
    'AUTH-SETPW-01 改密前旧密码可用',
  );

  const tokenOne = auth.createSession();
  const tokenTwo = auth.createSession();
  assert.notEqual(auth.getSession(tokenOne), null, 'AUTH-SETPW-01 会话 1 建立成功');
  assert.notEqual(auth.getSession(tokenTwo), null, 'AUTH-SETPW-01 会话 2 建立成功');

  await auth.setAdminPassword(nextPassword);
  assert.equal(auth.getSession(tokenOne), null, 'AUTH-SETPW-01 改密后旧会话 1 失效');
  assert.equal(auth.getSession(tokenTwo), null, 'AUTH-SETPW-01 改密后旧会话 2 失效');
  assert.equal(fs.existsSync(sentinel), false, 'AUTH-SETPW-01 admin-password.txt 被删除');
  assert.equal(await auth.verifyAdminPassword(nextPassword), true, 'AUTH-SETPW-01 新密码可用');
  assert.equal(await auth.verifyAdminPassword(currentPassword), false, 'AUTH-SETPW-01 旧密码失效');
});

test('AUTH-USER-01 用户名 3–32 位、无空白/控制字符；normalize trim；默认 admin', async () => {
  const auth = await loadAuth();
  assert.equal(auth.isValidAdminUsername('ab'), false, 'AUTH-USER-01 2 位过短');
  assert.equal(auth.isValidAdminUsername('abc'), true, 'AUTH-USER-01 3 位合法');
  assert.equal(auth.isValidAdminUsername('a'.repeat(32)), true, 'AUTH-USER-01 32 位合法');
  assert.equal(auth.isValidAdminUsername('a'.repeat(33)), false, 'AUTH-USER-01 33 位过长');
  assert.equal(auth.isValidAdminUsername('a b'), false, 'AUTH-USER-01 拒绝空格');
  assert.equal(auth.isValidAdminUsername('a\tb'), false, 'AUTH-USER-01 拒绝制表符');
  assert.equal(auth.isValidAdminUsername('a\nb'), false, 'AUTH-USER-01 拒绝换行');
  assert.equal(auth.isValidAdminUsername('a\x01b'), false, 'AUTH-USER-01 拒绝 C0 控制字符');
  assert.equal(auth.normalizeAdminUsername('  s419admin  '), 's419admin', 'AUTH-USER-01 trim');
  assert.equal(auth.normalizeAdminUsername(null), '', 'AUTH-USER-01 null 归空串');

  const { deleteSetting } = await import('../src/db.js');
  const saved = auth.getAdminUsername();
  try {
    deleteSetting('admin_username');
    assert.equal(auth.getAdminUsername(), 'admin', 'AUTH-USER-01 缺省用户名 admin');
  } finally {
    auth.setAdminUsername(saved);
  }
});

test('AUTH-CRED-01 verifyAdminCredentials 大小写不敏感；账号/密码错误组合均 false', async () => {
  const auth = await loadAuth();
  const username = 'S419ADMIN';
  const password = 's419-password-next-01';
  assert.equal(
    await auth.verifyAdminCredentials(username, password),
    true,
    'AUTH-CRED-01 大小写不敏感匹配',
  );
  // 防计时探测按行为锁：账号错误仍执行密码校验，四种错误组合全部 false。
  assert.equal(
    await auth.verifyAdminCredentials('s419-no-such-user', password),
    false,
    'AUTH-CRED-01 账号错误 + 正确密码',
  );
  assert.equal(
    await auth.verifyAdminCredentials(username, 's419-password-wrong'),
    false,
    'AUTH-CRED-01 正确账号 + 密码错误',
  );
  assert.equal(
    await auth.verifyAdminCredentials('s419-no-such-user', 's419-password-wrong'),
    false,
    'AUTH-CRED-01 账号密码均错误',
  );
});

test('AUTH-COOKIE-01 未设 COOKIE_DOMAIN：cookie 无 Domain 段，HttpOnly/SameSite=Lax 逐字锁定', async () => {
  const auth = await loadAuth();
  const session = await loadSession();
  assert.equal(auth.SESSION_COOKIE, 'cd_session', 'AUTH-COOKIE-01 常量 SESSION_COOKIE');
  assert.equal(auth.SESSION_MAX_AGE, 604800, 'AUTH-COOKIE-01 常量 SESSION_MAX_AGE');

  function cookieReq({ socket = {}, headers = {} } = {}) {
    return { socket, headers };
  }
  function cookieRes() {
    const out = { headers: {} };
    out.setHeader = (key, value) => {
      out.headers[key] = value;
    };
    return out;
  }

  const plain = cookieRes();
  session.setSessionCookie(cookieReq(), plain, 's419-cookie-token');
  assert.equal(
    plain.headers['Set-Cookie'],
    'cd_session=s419-cookie-token; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800',
    'AUTH-COOKIE-01 plain http：无 Domain、无 Secure',
  );

  const encrypted = cookieRes();
  session.setSessionCookie(cookieReq({ socket: { encrypted: true } }), encrypted, 'x');
  assert.equal(
    encrypted.headers['Set-Cookie'],
    'cd_session=x; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800; Secure',
    'AUTH-COOKIE-01 socket.encrypted 追加 Secure',
  );

  const forwarded = cookieRes();
  session.setSessionCookie(
    cookieReq({ headers: { 'x-forwarded-proto': 'https' } }),
    forwarded,
    'x',
  );
  assert.equal(
    forwarded.headers['Set-Cookie'].endsWith('; Secure'),
    true,
    'AUTH-COOKIE-01 x-forwarded-proto=https 追加 Secure',
  );

  const cleared = cookieRes();
  session.clearSessionCookie(cookieReq(), cleared);
  assert.equal(
    cleared.headers['Set-Cookie'],
    'cd_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
    'AUTH-COOKIE-01 登出清 cookie 属性与设置时一致（Max-Age=0）',
  );
});

test('AUTH-SINGLE-01 根门面与 modules/auth/session.js 路径共享同一 sessions 单例', async () => {
  const auth = await loadAuth();
  const session = await loadSession();
  const token = auth.createSession();
  const req = { headers: { cookie: `cd_session=${token}` } };
  const first = session.getAuth(req);
  assert.equal(Boolean(first.session), true, 'AUTH-SINGLE-01 session.js 读到根门面创建的会话');
  assert.equal(first.token === token, true, 'AUTH-SINGLE-01 token 原样返回');

  auth.destroyAllSessions();
  const second = session.getAuth(req);
  assert.equal(second.session, null, 'AUTH-SINGLE-01 根门面销毁后 session.js 读不到会话');
});
