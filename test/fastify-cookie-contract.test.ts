/*
 * 4.1 Cookie 契约：
 * - 生产代码只允许 @fastify/cookie 的 reply.setCookie/clearCookie 写会话 Cookie，
 *   不得再出现手写 Set-Cookie 的第二条路径（注释豁免）；
 * - 属性语义不变：cd_session、值 URL 编码一次、Path=/、HttpOnly、SameSite=Lax、
 *   Max-Age 取 auth 服务常量、仅可信代理 X-Forwarded-Proto=https 时 Secure、
 *   仅合法 COOKIE_DOMAIN 写 Domain；
 * - 401/429 不写 set-cookie；logout 204 与改密后旧 Cookie 再访问 /api/v1/auth/me
 *   为未认证。
 * 不逐字节/按属性顺序断言整串，统一按属性解析；不打印 token。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';
import { SESSION_COOKIE, SESSION_MAX_AGE } from '../src/modules/auth/core/service.js';
import { dirTs, dirTopTs } from './helpers/structure-baseline.ts';

type B3aContext = Awaited<ReturnType<typeof createB3aApp>>;
type HttpResult = { statusCode: number; payload: string; headers: Record<string, string> };
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type TestApp = B3aContext['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
type Context = Omit<B3aContext, 'app'> & { app: TestApp };
type CookieResponse = { headers: Record<string, string> };
type SetCookieItem = { name: string; value: string; attrs: Map<string, unknown>; raw: string };
type CookieAttrsOptions = { secure?: boolean; domain?: string };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'admin-pass-123';
const JSON_HEADERS = { 'content-type': 'application/json' };

/* ---------- 静态扫描：只允许 reply.setCookie/clearCookie ---------- */

function assertAiTopLevelScanned(scanned: Set<string>) {
  const aiTopLevelTs = fs
    .readdirSync(path.join(ROOT, 'src/shared/ai'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(aiTopLevelTs.length, dirTopTs('src/shared/ai'), 'src/shared/ai 顶层必须 9 个 .ts');
  for (const name of aiTopLevelTs) {
    assert.ok(
      scanned.has(`src/shared/ai/${name}`),
      `src/shared/ai/${name} 必须进入 Cookie 扫描集合`,
    );
  }
}

function assertModules4aScanned(scanned: Set<string>) {
  // 批次 4a/4b/4c/5a/5b/5c/5d/5e/5f/5g/5h/6a/6b/6c/6d/6e/10b/10c/10d/10e/10f/10g/10h：531 个 modules .ts 必须全部进入扫描集合（不写 Cookie）。
  for (const [dir, expected] of [
    ['auth', 10],
    ['settings', 9],
    ['audit-detail', 6],
    ['logs', 14],
    ['profile', 14],
    ['holidays', 14],
    ['b4', 21],
    // 批次 6：新增 rules-audit.ts（+1）。
    ['b3b', 155],
    ['b3c', 53],
    ['b5a', 8],
    ['b5b/mcp', 57],
    // 终审返工五：+tasks-runtime.ts。
    // 测试返工：+trigger-scheduler-seams.ts（三缝迁出）。
    ['b6a', 38],
    // 66：ai-workbench 批次 2 新增 usage/workbench-usage.ts（服务端口用量记录）。
    ['ai-gateway', 66],
    ['ai-tools', 42],
    ['backup', 19],
    ['tvbox', 17],
    ['vm-metrics', 9],
    ['monitor-services', 9],
    ['legado', 6],
    ['notifications', 5],
    ['monitor-hosts', 5],
    ['rule-formats', 2],
    ['proxy', 2],
    ['plugin-host', 85],
  ] as Array<[string, number]>) {
    const moduleTs = listJsFiles(path.join(ROOT, 'src/modules', dir))
      .filter((file) => file.endsWith('.ts') && !path.basename(file).startsWith('__probe'))
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .sort();
    assert.equal(moduleTs.length, expected, `src/modules/${dir} 必须 ${expected} 个 .ts`);
    for (const rel of moduleTs) {
      assert.ok(scanned.has(rel), `${rel} 必须进入 Cookie 扫描集合`);
    }
  }
}

function listJsFiles(dir: string, out: string[] = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listJsFiles(full, out);
    else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.ts')))
      out.push(full);
  }
  return out;
}

/** 去掉块注释与行注释（保留字符串里的 https:// 等）。 */
export function stripComments(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

// 批次 7f：infra 11 + composition 8 + entry 1 进入 Cookie 扫描集合（不写 Set-Cookie）。
function assertInfraCompositionEntryCookieScanned(scanned: Set<string>) {
  for (const [dir, expected] of [
    ['src/infra', 12],
    ['src/composition', 14],
    ['src/entry', 1],
  ] as Array<[string, number]>) {
    const files = fs
      .readdirSync(path.join(ROOT, dir))
      .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
      .sort();
    assert.equal(files.length, expected, `${dir} 必须 ${expected} 个 .ts（批次 7f）`);
    for (const name of files) {
      const rel = `${dir}/${name}`;
      assert.ok(scanned.has(rel), `${rel} 必须进入 Cookie 扫描集合`);
      assert.doesNotMatch(
        stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8')),
        /set-cookie/i,
      );
    }
  }
}

const FORBIDDEN_SET_COOKIE: Array<[RegExp, string]> = [
  [/\.\s*header\s*\(\s*['"`]set-cookie['"`]/i, 'reply.header(Set-Cookie)'],
  [/\.\s*setHeader\s*\(\s*['"`]set-cookie['"`]/i, 'setHeader(Set-Cookie)'],
  [/\[\s*['"`]set-cookie['"`]\s*\]\s*=/i, "headers['Set-Cookie'] 赋值"],
  [/writeHead\s*\([^)]*set-cookie/is, 'raw.writeHead(...Set-Cookie)'],
  [/['"`]set-cookie['"`]\s*:/i, '对象字面量 Set-Cookie 头'],
];

function assertContractsScanned(scanned: Set<string>) {
  // 批次 7a/7b：contracts 50 个 .ts 必须进入 Cookie 扫描集合（纯常量、不写 Set-Cookie）。
  const contractsTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/contracts'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    contractsTs.length,
    dirTs('src/http/fastify/contracts'),
    'contracts 必须恰为 54 个 .ts（含 L2 5 个）',
  );
  for (const name of contractsTs) {
    const rel = `src/http/fastify/contracts/${name}`;
    assert.ok(scanned.has(rel), `${rel} 必须进入 Cookie 扫描集合`);
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, rel), 'utf8'), /set-cookie/i);
  }
  // 批次 7c/7d：routes 42 个 .ts 必须进入 Cookie 扫描集合（不写 Set-Cookie）。
  const routesTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify/routes'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(
    routesTs.length,
    dirTs('src/http/fastify/routes'),
    'routes 必须恰为 46 个 .ts（含 L2 4 个）',
  );
  for (const name of routesTs) {
    const rel = `src/http/fastify/routes/${name}`;
    assert.ok(scanned.has(rel), `${rel} 必须进入 Cookie 扫描集合`);
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, rel), 'utf8'), /set-cookie/i);
  }
  // 批次 7e：fastify 顶层 22 个 .ts 必须进入 Cookie 扫描集合（auth-routes 仅用 reply.setCookie/clearCookie）。
  const fastifyTopTs = fs
    .readdirSync(path.join(ROOT, 'src/http/fastify'), { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.startsWith('__probe'),
    )
    .map((entry) => entry.name)
    .sort();
  assert.equal(
    fastifyTopTs.length,
    dirTopTs('src/http/fastify'),
    'fastify 顶层必须恰为 22 个 .ts（批次 7e 收口）',
  );
  for (const name of fastifyTopTs) {
    const rel = `src/http/fastify/${name}`;
    assert.ok(scanned.has(rel), `${rel} 必须进入 Cookie 扫描集合`);
    // 与主用例同口径：注释里的安全 why（如「不 Set-Cookie」）不算写入。
    assert.doesNotMatch(
      stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8')),
      /set-cookie/i,
    );
  }
}

function assertSharedCookieScanned(scanned: Set<string>): void {
  // 批次 2：shared 顶层 .ts 必须进入扫描集合，防止 rename 后静默失去覆盖。
  assert.ok(
    scanned.has('src/shared/access-path.ts'),
    'src/shared 顶层 .ts 必须进入 Cookie 扫描集合',
  );
  // 批次 3a：protocol 18 个 .ts 必须全部进入扫描集合（负向探针不计入存量计数）。
  const protocolTs = fs
    .readdirSync(path.join(ROOT, 'src/shared/ai/protocol'))
    .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
    .sort();
  assert.equal(protocolTs.length, dirTs('src/shared/ai/protocol'), 'protocol 必须 18 个 .ts');
  for (const name of protocolTs) {
    const rel = `src/shared/ai/protocol/${name}`;
    assert.ok(scanned.has(rel), `${rel} 必须进入 Cookie 扫描集合`);
  }
  // 批次 3b：holidays 4 + pricing 9 个 .ts 必须全部进入扫描集合（不写 Cookie）。
  for (const dir of ['holidays', 'pricing']) {
    const nestedTs = fs
      .readdirSync(path.join(ROOT, 'src/shared/ai', dir))
      .filter((name) => name.endsWith('.ts') && !name.startsWith('__probe'))
      .sort();
    assert.equal(nestedTs.length, dirTs(`src/shared/ai/${dir}`), `src/shared/ai/${dir} 数量`);
    for (const name of nestedTs) {
      const rel = `src/shared/ai/${dir}/${name}`;
      assert.ok(scanned.has(rel), `${rel} 必须进入 Cookie 扫描集合`);
    }
  }
  // 批次 3c：ai 顶层 .ts 必须全部进入扫描集合。
  assertAiTopLevelScanned(scanned);
}

test('生产代码只允许 reply.setCookie/clearCookie 写会话 Cookie（注释豁免）', () => {
  const hits = [];
  let setCookieUses = 0;
  const scanned = new Set<string>();
  for (const file of listJsFiles(path.join(ROOT, 'src'))) {
    scanned.add(path.relative(ROOT, file).split(path.sep).join('/'));
    const code = stripComments(fs.readFileSync(file, 'utf8'));
    if (/\breply\s*\.\s*(?:setCookie|clearCookie)\s*\(/.test(code)) setCookieUses += 1;
    const lines = code.split('\n');
    for (const [pattern, label] of FORBIDDEN_SET_COOKIE) {
      for (let index = 0; index < lines.length; index += 1) {
        if (pattern.test(lines[index])) {
          hits.push(`${path.relative(ROOT, file)}:${index + 1} ${label}`);
        }
      }
    }
  }
  assert.deepEqual(hits, [], `发现手写 Set-Cookie：\n${hits.join('\n')}`);
  assert.ok(setCookieUses > 0, '应存在 reply.setCookie/clearCookie 的写入路径');
  assertInfraCompositionEntryCookieScanned(scanned);
  assertSharedCookieScanned(scanned);
  assertModules4aScanned(scanned);
  assertContractsScanned(scanned);
});

/* ---------- 行为断言 ---------- */

function parseSetCookieHeader(header: string | string[] | undefined): SetCookieItem[] {
  const list = Array.isArray(header) ? header : header ? [header] : [];
  return list.map((raw) => {
    const parts = String(raw)
      .split(';')
      .map((item) => item.trim());
    const pair = parts.shift();
    assert.ok(pair, 'Set-Cookie 缺少 name=value');
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    const attrs = new Map();
    for (const part of parts) {
      const index = part.indexOf('=');
      if (index < 0) attrs.set(part.toLowerCase(), true);
      else attrs.set(part.slice(0, index).toLowerCase(), part.slice(index + 1));
    }
    return { name, value, attrs, raw: String(raw) };
  });
}

function sessionCookieOf(response: CookieResponse, name = SESSION_COOKIE) {
  const cookie = parseSetCookieHeader(response.headers['set-cookie']).find(
    (item) => item.name === name,
  );
  assert.ok(cookie, `缺少 Cookie ${name}`);
  return cookie;
}

/** 值必须可 URL 解码一次且不含 Cookie 分隔符/控制字符（不打印值）。 */
function assertCookieValueEncodedOnce(value: string) {
  assert.equal(typeof value, 'string');
  let decoded = '';
  assert.doesNotThrow(() => {
    decoded = decodeURIComponent(value);
  }, 'Cookie 值必须可 URL 解码');
  assert.ok(decoded.length > 0);
  assert.equal(encodeURIComponent(decoded), value, 'Cookie 值只编码一次');
  // eslint-disable-next-line no-control-regex -- 有意检查 Cookie 值中的控制字符
  assert.doesNotMatch(decoded, /[;,\s\u0000-\u001f\u007f]/);
}

function assertBaseAttrs(
  cookie: SetCookieItem,
  { secure = false, domain }: CookieAttrsOptions = {},
) {
  assert.equal(cookie.name, SESSION_COOKIE);
  assertCookieValueEncodedOnce(cookie.value);
  assert.equal(cookie.attrs.get('path'), '/');
  assert.equal(cookie.attrs.get('httponly'), true);
  assert.equal(String(cookie.attrs.get('samesite')).toLowerCase(), 'lax');
  assert.equal(Number(cookie.attrs.get('max-age')), SESSION_MAX_AGE);
  assert.equal(cookie.attrs.has('secure'), secure, `Secure=${secure}`);
  if (domain === undefined) assert.equal(cookie.attrs.has('domain'), false, '不得写 Domain');
  else assert.equal(cookie.attrs.get('domain'), domain);
}

function setupRequest(body: Record<string, unknown> = {}) {
  return {
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: JSON_HEADERS,
    payload: JSON.stringify({ username: 'admin', password: PASSWORD, ...body }),
  };
}

function loginRequest(password: string = PASSWORD, headers: Record<string, string> = {}) {
  return {
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { ...JSON_HEADERS, ...headers },
    payload: JSON.stringify({ username: 'admin', password }),
  };
}

function meRequest(cookie: string) {
  return { method: 'GET', url: '/api/v1/auth/me', headers: { cookie } };
}

test('setup/login 属性：名称、一次性编码、Path/HttpOnly/SameSite/Max-Age、HTTP 无 Secure', async (t: TestContext) => {
  const context = (await createB3aApp()) as Context;
  t.after(() => closeB3a(context));
  const { app } = context;

  const setup = await app.inject(setupRequest());
  assert.equal(setup.statusCode, 201, setup.payload);
  const setupCookie = sessionCookieOf(setup);
  assert.ok(setupCookie, 'setup 必须写 cd_session');
  assertBaseAttrs(setupCookie);
  assert.equal(parseSetCookieHeader(setup.headers['set-cookie']).length, 1, '只写一条会话 Cookie');

  const logout = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/logout',
    headers: { cookie: `${SESSION_COOKIE}=${setupCookie.value}` },
  });
  assert.equal(logout.statusCode, 204);
  const cleared = sessionCookieOf(logout);
  assert.ok(cleared, 'logout 必须清 Cookie');
  assert.equal(cleared.value, '');
  assert.equal(Number(cleared.attrs.get('max-age')), 0);
  assert.equal(cleared.attrs.get('path'), '/');
  assert.equal(cleared.attrs.get('httponly'), true);
  assert.equal(String(cleared.attrs.get('samesite')).toLowerCase(), 'lax');
  assert.equal(cleared.attrs.has('secure'), false);

  const login = await app.inject(loginRequest());
  assert.equal(login.statusCode, 200, login.payload);
  const loginCookie = sessionCookieOf(login);
  assert.ok(loginCookie, 'login 必须写 cd_session');
  assertBaseAttrs(loginCookie);
  assert.notEqual(loginCookie.value, setupCookie.value, '每次会话 token 必须不同');
});

test('Secure 只在可信代理 X-Forwarded-Proto=https 时出现', async (t: TestContext) => {
  const previous = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = '127.0.0.1';
  t.after(() => {
    if (previous === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = previous;
  });
  const context = (await createB3aApp()) as Context;
  t.after(() => closeB3a(context));
  const { app } = context;

  const direct = await app.inject(setupRequest());
  assert.equal(direct.statusCode, 201, direct.payload);
  assertBaseAttrs(sessionCookieOf(direct), { secure: false });

  const forwarded = await app.inject(loginRequest(PASSWORD, { 'x-forwarded-proto': 'https' }));
  assert.equal(forwarded.statusCode, 200, forwarded.payload);
  assertBaseAttrs(sessionCookieOf(forwarded), { secure: true });

  // 不可信代理头不改变 Secure（清掉信任列表后再发同样头）。
  delete process.env.TRUST_PROXY;
  const untrusted = await app.inject(loginRequest(PASSWORD, { 'x-forwarded-proto': 'https' }));
  assert.equal(untrusted.statusCode, 200, untrusted.payload);
  assertBaseAttrs(sessionCookieOf(untrusted), { secure: false });
});

test('COOKIE_DOMAIN：合法值写 Domain，非法/空不写', async (t: TestContext) => {
  const valid = (await createB3aApp({ cookieDomain: '.example.test' })) as Context;
  t.after(() => closeB3a(valid));
  const validSetup = await valid.app.inject(setupRequest());
  assert.equal(validSetup.statusCode, 201, validSetup.payload);
  assertBaseAttrs(sessionCookieOf(validSetup), { domain: '.example.test' });

  for (const cookieDomain of ['', 'bad domain', 'evil.test; Path=/', '.bad/domain']) {
    const context = (await createB3aApp({ cookieDomain })) as Context;
    t.after(() => closeB3a(context));
    const setup = await context.app.inject(setupRequest());
    assert.equal(setup.statusCode, 201, setup.payload);
    assertBaseAttrs(sessionCookieOf(setup), { domain: undefined });
  }
});

test('401 错误密码与登录限流 429 都不写 set-cookie', async (t: TestContext) => {
  const context = (await createB3aApp()) as Context;
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  assert.ok(cookie);

  const wrong = await app.inject(loginRequest('wrong-password'));
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.headers['set-cookie'], undefined);
  assert.equal(JSON.parse(wrong.payload).error.code, 'invalid_credentials');

  for (let index = 0; index < 5; index += 1) {
    const failed = await app.inject(loginRequest('wrong-password'));
    assert.equal(failed.statusCode, 401, `第 ${index + 1} 次失败`);
    assert.equal(failed.headers['set-cookie'], undefined);
  }
  const limited = await app.inject(loginRequest());
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['set-cookie'], undefined);
  assert.equal(limited.headers['retry-after'], '60');
  assert.equal(JSON.parse(limited.payload).error.code, 'rate_limited');
});

test('logout 204 后旧 Cookie 未认证；改密 200 清 Cookie 且旧会话失效', async (t: TestContext) => {
  const context = (await createB3aApp()) as Context;
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);

  const before = await app.inject(meRequest(cookie));
  assert.equal(JSON.parse(before.payload).data.authenticated, true);

  const logout = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/logout',
    headers: { cookie },
  });
  assert.equal(logout.statusCode, 204);
  assert.equal(logout.payload, '');
  const cleared = sessionCookieOf(logout);
  assert.ok(cleared);
  assert.equal(Number(cleared.attrs.get('max-age')), 0);

  const afterLogout = await app.inject(meRequest(cookie));
  assert.equal(afterLogout.statusCode, 200);
  assert.equal(JSON.parse(afterLogout.payload).data.authenticated, false);

  // 重新登录后改密：响应清 Cookie，旧会话（服务端 destroyAll）立即失效。
  const login = await app.inject(loginRequest());
  assert.equal(login.statusCode, 200, login.payload);
  const live = `${SESSION_COOKIE}=${sessionCookieOf(login).value}`;
  const changed = await app.inject({
    method: 'PUT',
    url: '/api/v1/settings/password',
    headers: { ...JSON_HEADERS, cookie: live },
    payload: JSON.stringify({ currentPassword: PASSWORD, newPassword: 'admin-pass-456' }),
  });
  assert.equal(changed.statusCode, 200, changed.payload);
  assert.equal(JSON.parse(changed.payload).data.passwordChanged, true);
  const changedCookie = sessionCookieOf(changed);
  assert.ok(changedCookie, '改密必须清 Cookie');
  assert.equal(changedCookie.value, '');
  assert.equal(Number(changedCookie.attrs.get('max-age')), 0);
  const afterChange = await app.inject(meRequest(live));
  assert.equal(afterChange.statusCode, 200);
  assert.equal(JSON.parse(afterChange.payload).data.authenticated, false);
});
