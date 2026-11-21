/*
 * S4-19 C1 auth cookie/会话套件（AC-01）：COOKIE_DOMAIN=.example.test 进程内合成值，
 * 进程在 import 前设置（src/infra/config.js import 时读取）；断言 Domain 段、
 * Secure 判定、清 cookie 属性一致与 parseCookies/getAuth。
 * 只经 base 公共入口 src/modules/auth/session.js、src/auth.js、src/db.js；合成数据。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s419-auth-cookie-'), {
  mode: 0o700,
});
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
process.env.ADMIN_PASSWORD = '';
const previousCookieDomain = process.env.COOKIE_DOMAIN;
process.env.COOKIE_DOMAIN = '.example.test';

const auth = await import('../src/auth.js');
const session = await import('../src/modules/auth/session.js');
const { db } = await import('../src/db.js');

test.after(() => {
  auth.destroyAllSessions();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  if (previousCookieDomain === undefined) delete process.env.COOKIE_DOMAIN;
  else process.env.COOKIE_DOMAIN = previousCookieDomain;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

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

test('COOKIE-DOMAIN-01 设置 COOKIE_DOMAIN 时 Domain 段位置与分隔逐字锁定', () => {
  const res = cookieRes();
  session.setSessionCookie(cookieReq(), res, 's419-cookie-token');
  assert.equal(
    res.headers['Set-Cookie'],
    'cd_session=s419-cookie-token; Path=/; Domain=.example.test; HttpOnly; SameSite=Lax; Max-Age=604800',
    'COOKIE-DOMAIN-01 Domain 在 Path 后、HttpOnly 前，无 Secure',
  );

  const secure = cookieRes();
  session.setSessionCookie(cookieReq({ socket: { encrypted: true } }), secure, 'x');
  assert.equal(
    secure.headers['Set-Cookie'],
    'cd_session=x; Path=/; Domain=.example.test; HttpOnly; SameSite=Lax; Max-Age=604800; Secure',
    'COOKIE-DOMAIN-01 HTTPS 时 Secure 追加在末尾',
  );

  const forwarded = cookieRes();
  session.setSessionCookie(
    cookieReq({ headers: { 'x-forwarded-proto': 'https, http' } }),
    forwarded,
    'x',
  );
  assert.equal(
    forwarded.headers['Set-Cookie'].endsWith('; Secure'),
    true,
    'COOKIE-DOMAIN-01 x-forwarded-proto 取第一个值判定 Secure',
  );
});

test('COOKIE-DOMAIN-02 清 cookie 与设置时属性集合一致（Max-Age=0、空值）', () => {
  const res = cookieRes();
  session.clearSessionCookie(cookieReq(), res);
  assert.equal(
    res.headers['Set-Cookie'],
    'cd_session=; Path=/; Domain=.example.test; HttpOnly; SameSite=Lax; Max-Age=0',
    'COOKIE-DOMAIN-02 登出清 cookie 属性一致',
  );

  const secure = cookieRes();
  session.clearSessionCookie(cookieReq({ headers: { 'x-forwarded-proto': 'https' } }), secure);
  assert.equal(
    secure.headers['Set-Cookie'],
    'cd_session=; Path=/; Domain=.example.test; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
    'COOKIE-DOMAIN-02 HTTPS 下清 cookie 同样带 Secure',
  );
});

test('COOKIE-SECURE-01 isSecure 三分支：encrypted / x-forwarded-proto / 明文', () => {
  assert.equal(session.isSecure(cookieReq({ socket: { encrypted: true } })), true);
  assert.equal(session.isSecure(cookieReq({ headers: { 'x-forwarded-proto': 'https' } })), true);
  assert.equal(session.isSecure(cookieReq({ headers: { 'x-forwarded-proto': 'http' } })), false);
  assert.equal(session.isSecure(cookieReq()), false, 'COOKIE-SECURE-01 明文 http 不加 Secure');
});

test('COOKIE-PARSE-01 parseCookies 解码、跳过无值片段、坏编码回退原文', () => {
  assert.deepEqual(
    session.parseCookies(cookieReq({ headers: { cookie: 'a=1; b=hello%20world' } })),
    { a: '1', b: 'hello world' },
  );
  assert.deepEqual(session.parseCookies(cookieReq()), {});
  assert.deepEqual(
    session.parseCookies(cookieReq({ headers: { cookie: 'novalue; =empty; c=%E0%A4%A' } })),
    { c: '%E0%A4%A' },
    'COOKIE-PARSE-01 坏编码回退原文，无 = 与空键片段跳过',
  );
});

test('COOKIE-AUTH-01 getAuth 经 cookie 头读到根门面创建的会话，销毁后为空', () => {
  const token = auth.createSession();
  const req = cookieReq({ headers: { cookie: `cd_session=${token}` } });
  const first = session.getAuth(req);
  assert.equal(Boolean(first.session), true, 'COOKIE-AUTH-01 会话命中');
  assert.equal(first.token === token, true, 'COOKIE-AUTH-01 token 原样返回');

  auth.destroySession(token);
  const second = session.getAuth(req);
  assert.equal(second.session, null, 'COOKIE-AUTH-01 单会话销毁后为 null');

  const missing = session.getAuth(cookieReq({ headers: { cookie: 'other=x' } }));
  assert.equal(missing.session, null, 'COOKIE-AUTH-01 无会话 cookie 时为 null');
  assert.equal(missing.token, '', 'COOKIE-AUTH-01 无会话 cookie 时 token 为空串');
});
