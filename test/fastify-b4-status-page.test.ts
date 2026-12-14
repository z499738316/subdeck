/*
 * B4-AC-05：状态页管理与公开页（真实回环端口公开面 + inject 管理面）。
 *
 * 覆盖：严格布尔/首次启用生成 slug+token/reveal 409·503/rotate/reset/重新启用、
 * 公开页 token 优先级、统一 404 HTML、200/404 头逐字节、缓存 30s 与设置失效、
 * 双实例缓存隔离、HTML 白名单/转义/分组/心跳、坏 query 不落 JSON 错误、
 * 旧 /status-page 前缀不进入渲染器。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { auditRows, closeB4, createB4App } from './helpers/b4-app.ts';
import {
  FIXTURE_STATUS_TOKEN,
  seedHeartbeat,
  seedMonitor,
  seedStatusPage,
} from './helpers/b4-fixtures.ts';
import { rawRequest } from './helpers/b4-raw-http.ts';

type CreateB4AppSeam = (options?: B4Options) => Promise<B4Context>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  contentType?: string;
};
type B4Context = Omit<Awaited<ReturnType<typeof createB4App>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type B4Options = {
  withSecretKey?: boolean;
  agentAssetRoots?: string[];
  b4VmConfig?: object;
  b4Clock?: () => number;
  withoutAdmin?: boolean;
  b4Crypto?: unknown;
};
type PageEnv = { port: number };
type RawRequestOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};
type RawResponse = {
  status: number;
  headers: Record<string, string>;
  raw: Buffer;
  text: string;
};
type Db = Awaited<ReturnType<typeof createB4App>>['db'];

const CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const FIXTURE_SLUG = `sp-${'ab'.repeat(16)}`;
const DEFAULT_VIEW = { enabled: false, tokenRequired: false, path: '', tokenHint: '' };

async function setupPage(
  t: TestContext,
  { listen = false, now = Date.now() }: { listen?: boolean; now?: number } = {},
) {
  let clock = now;
  const context = await (createB4App as CreateB4AppSeam)({
    b4Clock: () => clock,
  });
  t.after(() => closeB4(context));
  let port = 0;
  if (listen) port = Number(new URL(await context.listen()).port);
  return {
    context,
    port,
    now: () => clock,
    advance(ms: number) {
      clock += ms;
    },
  };
}

async function getView(context: B4Context) {
  const res = await context.request('GET', '/api/v1/status-pages/current');
  assert.equal(res.statusCode, 200, res.payload);
  return JSON.parse(res.payload).data;
}

async function updatePage(context: B4Context, body: unknown) {
  const res = await context.request('PUT', '/api/v1/status-pages/current', { body });
  assert.equal(res.statusCode, 200, res.payload);
  return JSON.parse(res.payload).data;
}

async function revealToken(context: B4Context) {
  const res = await context.request('POST', '/api/v1/status-pages/current/secrets/token/reveal');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['cache-control'], 'no-store');
  return JSON.parse(res.payload).data.token;
}

function page(env: PageEnv, requestPath: string, options: RawRequestOptions = {}) {
  return rawRequest(env.port, { path: requestPath, ...options });
}

function assertHtml404(response: RawResponse, expectedBody?: Buffer) {
  assert.equal(response.status, 404);
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['content-security-policy'], CSP);
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['content-length'], String(response.raw.length));
  assert.ok(response.text.includes('页面不存在'));
  if (expectedBody) assert.deepEqual(response.raw, expectedBody);
}

function assertHtml200(response: RawResponse) {
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['content-security-policy'], CSP);
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['content-length'], String(response.raw.length));
  assert.equal(response.headers.etag, undefined);
  for (const key of Object.keys(response.headers)) {
    assert.equal(key.startsWith('access-control-'), false);
  }
}

test('默认关闭：GET current 返回白名单视图', async (t) => {
  const env = await setupPage(t);
  const res = await env.context.request('GET', '/api/v1/status-pages/current');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(String(res.headers['content-type']), /^application\/json/);
  const data = JSON.parse(res.payload).data;
  assert.deepEqual(data, DEFAULT_VIEW);
  assert.deepEqual(Object.keys(data).sort(), ['enabled', 'path', 'tokenHint', 'tokenRequired']);
});

test('PUT 严格布尔：缺一/非布尔/未知字段 422 且不落设置', async (t) => {
  const env = await setupPage(t);
  const cases = [
    [{ enabled: true }, 'body.tokenRequired'],
    [{ enabled: 'true', tokenRequired: false }, 'body.enabled'],
    [{ enabled: 1, tokenRequired: false }, 'body.enabled'],
    [{ enabled: true, tokenRequired: 0 }, 'body.tokenRequired'],
    [{ enabled: true, tokenRequired: false, extra: 1 }, 'body.extra'],
  ];
  for (const [body, fieldPath] of cases) {
    const res = await env.context.request('PUT', '/api/v1/status-pages/current', { body });
    assert.equal(res.statusCode, 422, JSON.stringify(body));
    const error = JSON.parse(res.payload).error;
    assert.equal(error.code, 'validation_failed');
    assert.equal(error.fieldErrors[0].path, fieldPath);
  }
  assert.deepEqual(await getView(env.context), DEFAULT_VIEW);
  assert.equal(auditRows(env.context.db, 'status_page.update').length, 0);
});

test('首次启用生成 sp- slug 与 spt_ token，视图不含明文', async (t) => {
  const env = await setupPage(t);
  const res = await env.context.request('PUT', '/api/v1/status-pages/current', {
    body: { enabled: true, tokenRequired: true },
  });
  assert.equal(res.statusCode, 200);
  const view = JSON.parse(res.payload).data;
  assert.equal(view.enabled, true);
  assert.equal(view.tokenRequired, true);
  assert.match(view.path, /^\/status\/sp-[0-9a-f]{32}$/);
  assert.ok(view.tokenHint.length > 0);
  assert.ok(view.tokenHint.length < 32);

  const token = await revealToken(env.context);
  assert.match(token, /^spt_[A-Za-z0-9]{32}$/);
  assert.notEqual(view.tokenHint, token);
  assert.equal(JSON.stringify(view).includes(token), false);

  const audits = auditRows(env.context.db, 'status_page.update');
  assert.equal(audits.length, 1);
  assert.deepEqual(JSON.parse(audits[0].detail), {
    enabled: true,
    tokenRequired: true,
    resetSlug: true,
    rotatedToken: true,
  });
  assert.equal(JSON.stringify(audits).includes(token), false);
});

test('reveal：未配置 token 409 conflict，已配置 200 no-store', async (t) => {
  const env = await setupPage(t);
  let res = await env.context.request('POST', '/api/v1/status-pages/current/secrets/token/reveal');
  assert.equal(res.statusCode, 409);
  assert.equal(JSON.parse(res.payload).error.code, 'conflict');
  await updatePage(env.context, { enabled: true, tokenRequired: false });
  res = await env.context.request('POST', '/api/v1/status-pages/current/secrets/token/reveal');
  assert.equal(res.statusCode, 409);
  await updatePage(env.context, { enabled: true, tokenRequired: true });
  res = await env.context.request('POST', '/api/v1/status-pages/current/secrets/token/reveal');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(JSON.parse(res.payload).data.token, /^spt_[A-Za-z0-9]{32}$/);
});

test('rotate-token：slug 不变，旧 token 立即 404', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: true });
  const token1 = await revealToken(env.context);
  const res = await env.context.request(
    'POST',
    '/api/v1/status-pages/current/actions/rotate-token',
  );
  assert.equal(res.statusCode, 200);
  const rotated = JSON.parse(res.payload).data;
  assert.equal(rotated.path, view.path);
  const token2 = await revealToken(env.context);
  assert.notEqual(token2, token1);
  assertHtml404(await page(env, `${view.path}?token=${token1}`));
  assertHtml200(await page(env, `${view.path}?token=${token2}`));
  const audits = auditRows(env.context.db, 'status_page.rotate_token');
  assert.equal(audits.length, 1);
  assert.equal(JSON.stringify(audits).includes(token1), false);
});

test('reset-slug：新 slug，旧分享链接 404', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: true });
  const token = await revealToken(env.context);
  const res = await env.context.request('POST', '/api/v1/status-pages/current/actions/reset-slug');
  assert.equal(res.statusCode, 200);
  const reset = JSON.parse(res.payload).data;
  assert.notEqual(reset.path, view.path);
  assert.match(reset.path, /^\/status\/sp-[0-9a-f]{32}$/);
  assertHtml404(await page(env, `${view.path}?token=${token}`));
  assertHtml200(await page(env, `${reset.path}?token=${token}`));
});

test('关闭后重新启用重置 slug 并轮换已有 token', async (t) => {
  const env = await setupPage(t, { listen: true });
  const first = await updatePage(env.context, { enabled: true, tokenRequired: true });
  const token1 = await revealToken(env.context);
  const disabled = await updatePage(env.context, { enabled: false, tokenRequired: true });
  assert.equal(disabled.enabled, false);
  assertHtml404(await page(env, `${first.path}?token=${token1}`));
  const second = await updatePage(env.context, { enabled: true, tokenRequired: true });
  assert.notEqual(second.path, first.path);
  const token2 = await revealToken(env.context);
  assert.notEqual(token2, token1);
  assertHtml404(await page(env, `${first.path}?token=${token1}`));
  assertHtml404(await page(env, `${second.path}?token=${token1}`));
  assertHtml200(await page(env, `${second.path}?token=${token2}`));
  const audits = auditRows(env.context.db, 'status_page.update');
  assert.equal(audits.length, 3);
  for (const row of audits) assert.equal(JSON.stringify(row).includes(token1), false);
});

test('status_page.* 审计不含 token 明文', async (t) => {
  const env = await setupPage(t);
  await updatePage(env.context, { enabled: true, tokenRequired: true });
  await env.context.request('POST', '/api/v1/status-pages/current/secrets/token/reveal');
  await env.context.request('POST', '/api/v1/status-pages/current/actions/rotate-token');
  await env.context.request('POST', '/api/v1/status-pages/current/actions/reset-slug');
  for (const action of [
    'status_page.update',
    'status_page.reveal_token',
    'status_page.rotate_token',
    'status_page.reset_slug',
  ]) {
    const rows = auditRows(env.context.db, action);
    assert.ok(rows.length >= 1, action);
    for (const row of rows) {
      assert.equal(JSON.stringify(row).includes('spt_'), false, action);
      assert.ok(row.request_id);
    }
  }
});

test('默认关闭：公开页 404 HTML，HEAD 同头空 body', async (t) => {
  const env = await setupPage(t, { listen: true });
  const res = await page(env, `/status/${FIXTURE_SLUG}`);
  assertHtml404(res);
  const head = await page(env, `/status/${FIXTURE_SLUG}`, { method: 'HEAD' });
  assert.equal(head.status, 404);
  assert.equal(head.raw.length, 0);
  assert.equal(head.headers['content-length'], res.headers['content-length']);
  assert.equal(head.headers['content-security-policy'], CSP);
  assert.equal(head.headers['x-content-type-options'], 'nosniff');
});

test('旧 /status-page 前缀不进入渲染器：统一纯文本 404', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: false });
  const slug = view.path.split('/').pop();
  const res = await page(env, `/status-page/${slug}`);
  assert.equal(res.status, 404);
  assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(res.headers['content-security-policy'], undefined);
  assert.equal(res.text, 'Not Found');
  assert.equal(res.text.includes('页面不存在'), false);

  // 旧路径在任何方法下都不会被渲染器接住（无 HTML/405）。
  for (const method of ['HEAD', 'POST']) {
    const legacy = await page(env, `/status-page/${slug}`, {
      method,
      body: method === 'HEAD' ? undefined : 'ignored',
    });
    assert.equal(legacy.status, 404, method);
    assert.equal(legacy.headers['content-security-policy'], undefined, method);
  }

  // 对照组：新 /status/ 前缀仍正常渲染。
  assertHtml200(await page(env, view.path));
});

test('tokenRequired=false：token 被忽略，200 头精确且 HEAD 空 body', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: false });
  for (const requestPath of [view.path, `${view.path}?token=wrong`, `${view.path}?token=`]) {
    assertHtml200(await page(env, requestPath));
  }
  const get = await page(env, view.path);
  const head = await page(env, view.path, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  assert.equal(head.headers['content-length'], get.headers['content-length']);
  for (const key of [
    'content-type',
    'cache-control',
    'content-security-policy',
    'referrer-policy',
    'x-robots-tag',
    'x-content-type-options',
  ]) {
    assert.equal(head.headers[key], get.headers[key], key);
  }
});

test('tokenRequired=true：query token 优先于 X-Access-Token', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: true });
  const token = await revealToken(env.context);
  assertHtml404(await page(env, view.path));
  assertHtml404(await page(env, `${view.path}?token=wrong`));
  assertHtml404(await page(env, view.path, { headers: { 'x-access-token': 'wrong' } }));
  assertHtml200(await page(env, view.path, { headers: { 'x-access-token': token } }));
  assertHtml404(
    await page(env, `${view.path}?token=wrong`, { headers: { 'x-access-token': token } }),
  );
  assertHtml200(
    await page(env, `${view.path}?token=${token}`, { headers: { 'x-access-token': 'wrong' } }),
  );
  const get = await page(env, `${view.path}?token=${token}`);
  const head = await page(env, `${view.path}?token=${token}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.raw.length, 0);
  assert.equal(head.headers['content-length'], get.headers['content-length']);
  const wrongGet = await page(env, `${view.path}?token=wrong`);
  assertHtml404(wrongGet);
  const headWrong = await page(env, `${view.path}?token=wrong`, { method: 'HEAD' });
  assert.equal(headWrong.status, 404);
  assert.equal(headWrong.raw.length, 0);
  assert.equal(headWrong.headers['content-length'], wrongGet.headers['content-length']);
});

test('关闭/轮换/重置/错误 token 统一 404 HTML 同体', async (t) => {
  const env = await setupPage(t, { listen: true });
  const baseline = await page(env, `/status/${FIXTURE_SLUG}`);
  assertHtml404(baseline);
  const view = await updatePage(env.context, { enabled: true, tokenRequired: true });
  const token = await revealToken(env.context);
  assertHtml404(await page(env, `${view.path}?token=wrong`), baseline.raw);
  await env.context.request('POST', '/api/v1/status-pages/current/actions/rotate-token');
  assertHtml404(await page(env, `${view.path}?token=${token}`), baseline.raw);
  const token2 = await revealToken(env.context);
  assertHtml200(await page(env, `${view.path}?token=${token2}`));
  const resetRes = await env.context.request(
    'POST',
    '/api/v1/status-pages/current/actions/reset-slug',
  );
  const newPath = JSON.parse(resetRes.payload).data.path;
  assertHtml404(await page(env, `${view.path}?token=${token2}`), baseline.raw);
  assertHtml200(await page(env, `${newPath}?token=${token2}`));
  await updatePage(env.context, { enabled: false, tokenRequired: true });
  assertHtml404(await page(env, `${newPath}?token=${token2}`), baseline.raw);
});

test('非 GET/HEAD 返回 404 HTML（不是 405）', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: true });
  const baseline = (await page(env, view.path)).raw;
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const res = await page(env, view.path, {
      method,
      body: method === 'OPTIONS' ? undefined : 'ignored',
    });
    assert.equal(res.status, 404, method);
    assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(res.headers.allow, undefined);
    assert.deepEqual(res.raw, baseline);
  }
});

// 批次 10j：默认 setup 生成 secret.key；缺失即失败（与直接解引用等价的显式守卫）。
function requireKey(context: { key: Buffer | null }): Buffer {
  assert.ok(context.key, 'secret.key 未生成');
  return context.key;
}

function seedPageWorld(db: Db, key: Buffer, nowMs: number) {
  const main = seedMonitor(db, key, {
    name: '服务甲',
    group: 'A组',
    status: 'up',
    target: 'http://sentinel-target.test/secret-path',
    summary: 'http://sentinel-target.test',
    lastCheckedAt: new Date(nowMs - 60_000).toISOString(),
    lastNotifyDetail: 'sentinel-notify-detail',
  });
  for (let index = 0; index < 44; index += 1) {
    const checkedAt = new Date(nowMs - 3_600_000 + index * 1000).toISOString();
    seedHeartbeat(db, main.id, { status: 'up', checkedAt });
  }
  for (let index = 0; index < 11; index += 1) {
    const checkedAt = new Date(nowMs - 1_800_000 + index * 1000).toISOString();
    seedHeartbeat(db, main.id, { status: 'down', checkedAt });
  }
  for (let index = 0; index < 5; index += 1) {
    const checkedAt = new Date(nowMs - 2 * 86_400_000 + index * 1000).toISOString();
    seedHeartbeat(db, main.id, { status: index < 2 ? 'up' : 'down', checkedAt });
  }
  seedMonitor(db, key, { name: '服务乙', group: 'B组', status: 'down' });
  seedMonitor(db, key, { name: '攻击', group: '"><img onerror=alert(1)>', status: 'pending' });
  seedMonitor(db, key, { name: '<script>alert(1)</script>', group: '', status: 'up' });
  seedMonitor(db, key, { name: '已禁用', enabled: false, status: 'up' });
  seedMonitor(db, key, { name: '已暂停', status: 'paused' });
}

test('200 HTML：白名单内容/状态/可用率/50 心跳/分组/XSS 转义', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: false });
  seedPageWorld(env.context.db, requireKey(env.context), env.now());
  const html = (await page(env, view.path)).text;
  assert.match(html, /<html lang="zh-CN">/);
  assert.ok(html.includes('整体状态：异常'));
  assert.ok(html.includes('服务甲') && html.includes('服务乙'));
  assert.ok(html.includes('24h 80.00%'));
  assert.ok(html.includes('30d 76.67%'));
  const barGroups = [...html.matchAll(/<div class="bars" aria-hidden="true">(.*?)<\/div>/g)];
  assert.equal(barGroups.length, 4);
  for (const barGroup of barGroups) {
    assert.equal((barGroup[1].match(/class="hb /g) || []).length, 50);
  }
  assert.ok(html.includes('最近检查'));
  assert.ok(html.includes('>正常</span>'));
  assert.ok(html.includes('>离线</span>'));
  assert.ok(html.includes('>检测中</span>'));
  const groups = [...html.matchAll(/<h2>(.*?)<\/h2>/g)].map((match) => match[1]);
  assert.ok(groups.includes('A组') && groups.includes('B组'));
  assert.equal(groups.at(-1), '未分组');
  for (const sentinel of ['sentinel-target', 'secret-path', 'sentinel-notify-detail']) {
    assert.equal(html.includes(sentinel), false, sentinel);
  }
  assert.equal(html.includes('已禁用'), false);
  assert.equal(html.includes('已暂停'), false);
  assert.equal(html.includes('<script>'), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&quot;&gt;&lt;img onerror=alert(1)&gt;'));
  assert.ok(html.includes('name="viewport" content="width=device-width, initial-scale=1"'));
  assert.ok(html.includes('main{max-width:720px'));
  assert.ok(html.includes('prefers-color-scheme'));
});

test('空数据：整体与列表都显示 暂无监控', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: false });
  const res = await page(env, view.path);
  assertHtml200(res);
  assert.ok(res.text.includes('整体状态：暂无监控'));
  assert.ok(res.text.includes('class="empty-state">暂无监控'));
});

test('整体状态：全部正常与存在检测中', async (t) => {
  const healthy = await setupPage(t, { listen: true });
  const healthyView = await updatePage(healthy.context, { enabled: true, tokenRequired: false });
  seedMonitor(healthy.context.db, requireKey(healthy.context), { name: '正常服务', status: 'up' });
  assert.ok((await page(healthy, healthyView.path)).text.includes('整体状态：正常'));
  const checking = await setupPage(t, { listen: true });
  const checkingView = await updatePage(checking.context, { enabled: true, tokenRequired: false });
  seedMonitor(checking.context.db, requireKey(checking.context), {
    name: '待检服务',
    status: 'pending',
  });
  assert.ok((await page(checking, checkingView.path)).text.includes('整体状态：检测中'));
});

test('渲染缓存 30 秒；31 秒后反映数据变化', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: false });
  const monitor = seedMonitor(env.context.db, requireKey(env.context), {
    name: '缓存甲',
    status: 'up',
  });
  const first = await page(env, view.path);
  assertHtml200(first);
  assert.ok(first.text.includes('缓存甲'));
  env.context.db
    .prepare('UPDATE service_monitors SET name = ? WHERE id = ?')
    .run('缓存乙', monitor.id);
  const cached = await page(env, view.path);
  assert.ok(cached.text.includes('缓存甲'));
  assert.equal(cached.text.includes('缓存乙'), false);
  env.advance(31_000);
  const refreshed = await page(env, view.path);
  assert.ok(refreshed.text.includes('缓存乙'));
});

test('设置变化立即失效：轮换/重置/关闭，错误 token 不被缓存成 200', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: true });
  const token1 = await revealToken(env.context);
  assertHtml200(await page(env, `${view.path}?token=${token1}`));
  await env.context.request('POST', '/api/v1/status-pages/current/actions/rotate-token');
  const token2 = await revealToken(env.context);
  assertHtml404(await page(env, `${view.path}?token=${token1}`));
  assertHtml200(await page(env, `${view.path}?token=${token2}`));
  const reset = await env.context.request(
    'POST',
    '/api/v1/status-pages/current/actions/reset-slug',
  );
  const newPath = JSON.parse(reset.payload).data.path;
  assertHtml404(await page(env, `${view.path}?token=${token2}`));
  assertHtml200(await page(env, `${newPath}?token=${token2}`));
  await updatePage(env.context, { enabled: false, tokenRequired: true });
  assertHtml404(await page(env, `${newPath}?token=${token2}`));
  const reenabled = await updatePage(env.context, { enabled: true, tokenRequired: true });
  const token3 = await revealToken(env.context);
  assertHtml200(await page(env, `${reenabled.path}?token=${token3}`));
});

test('两个 app 实例状态页缓存互不影响', async (t) => {
  const first = await setupPage(t, { listen: true });
  const second = await setupPage(t, { listen: true });
  for (const env of [first, second]) {
    seedStatusPage(env.context.db, requireKey(env.context), {
      enabled: true,
      tokenRequired: true,
      slug: FIXTURE_SLUG,
      token: FIXTURE_STATUS_TOKEN,
    });
  }
  seedMonitor(first.context.db, requireKey(first.context), { name: '实例甲', status: 'up' });
  seedMonitor(second.context.db, requireKey(second.context), { name: '实例乙', status: 'up' });
  const requestPath = `/status/${FIXTURE_SLUG}?token=${FIXTURE_STATUS_TOKEN}`;
  const pageA = await page(first, requestPath);
  const pageB = await page(second, requestPath);
  assert.ok(pageA.text.includes('实例甲'));
  assert.equal(pageA.text.includes('实例乙'), false);
  assert.ok(pageB.text.includes('实例乙'));
  assert.equal(pageB.text.includes('实例甲'), false);
  first.context.db.prepare('UPDATE service_monitors SET name = ?').run('实例甲改');
  const cached = await page(first, requestPath);
  assert.ok(cached.text.includes('实例甲'));
  assert.equal(cached.text.includes('实例甲改'), false);
  assert.ok((await page(second, requestPath)).text.includes('实例乙'));
});

test('坏 token query 不落 3.0 JSON 错误：404 HTML 或 tokenRequired=false 时 200', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: true });
  const res = await page(env, `${view.path}?token=%`);
  assert.equal(res.status, 404);
  assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
  assert.ok(res.text.includes('页面不存在'));
  assert.equal(res.text.includes('"error"'), false);
  const open = await updatePage(env.context, { enabled: true, tokenRequired: false });
  const ok = await page(env, `${open.path}?token=%`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['content-type'], 'text/html; charset=utf-8');
});

const KEY_UNAVAILABLE = {
  keyPresent: false,
  decrypt: (): null => null,
  encrypt: () => {
    throw new Error('key unavailable');
  },
};

function settingsRow(db: Db, key: string) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
}

test('已有 token 但 key 缺失/不可解密：PUT 返回 503，不写设置/审计（C7）', async (t) => {
  for (const crypto of [
    KEY_UNAVAILABLE,
    { keyPresent: true, decrypt: (): null => null, encrypt: () => 'cipher' },
  ]) {
    const context = await (createB4App as CreateB4AppSeam)({
      withSecretKey: false,
      b4Crypto: crypto,
    });
    t.after(() => closeB4(context));
    seedStatusPage(context.db, context.key ?? Buffer.alloc(0), {
      enabled: true,
      tokenRequired: true,
      slug: FIXTURE_SLUG,
      tokenCipher: 'sentinel-cipher',
      tokenHint: 'spt_…enti',
    });
    const before = {
      slug: settingsRow(context.db, 'monitor_status_page_slug'),
      cipher: settingsRow(context.db, 'monitor_status_page_token_cipher'),
      enabled: settingsRow(context.db, 'monitor_status_page_enabled'),
      tokenRequired: settingsRow(context.db, 'monitor_status_page_token_required'),
    };
    const res = await context.request('PUT', '/api/v1/status-pages/current', {
      body: { enabled: true, tokenRequired: true },
    });
    assert.equal(res.statusCode, 503, res.payload);
    assert.equal(JSON.parse(res.payload).error.code, 'unavailable');
    assert.deepEqual(
      {
        slug: settingsRow(context.db, 'monitor_status_page_slug'),
        cipher: settingsRow(context.db, 'monitor_status_page_token_cipher'),
        enabled: settingsRow(context.db, 'monitor_status_page_enabled'),
        tokenRequired: settingsRow(context.db, 'monitor_status_page_token_required'),
      },
      before,
    );
    assert.equal(auditRows(context.db, 'status_page.update').length, 0);
  }
});

test('多字段更新事务化：中途写失败整体回滚，修复后可重试（C9）', async (t) => {
  const env = await setupPage(t);
  env.context.db.exec(
    'CREATE TRIGGER b4_fail_hint BEFORE INSERT ON settings ' +
      "WHEN NEW.key = 'monitor_status_page_token_hint' " +
      "BEGIN SELECT RAISE(ABORT, 'hint write failed'); END;",
  );
  const failed = await env.context.request('PUT', '/api/v1/status-pages/current', {
    body: { enabled: true, tokenRequired: true },
  });
  assert.equal(failed.statusCode, 500, failed.payload);
  assert.equal(JSON.parse(failed.payload).error.code, 'internal_error');
  assert.equal(settingsRow(env.context.db, 'monitor_status_page_slug'), undefined);
  assert.equal(settingsRow(env.context.db, 'monitor_status_page_token_cipher'), undefined);
  assert.equal(settingsRow(env.context.db, 'monitor_status_page_enabled'), undefined);
  assert.equal(settingsRow(env.context.db, 'monitor_status_page_token_required'), undefined);
  assert.equal(auditRows(env.context.db, 'status_page.update').length, 0);

  env.context.db.exec('DROP TRIGGER b4_fail_hint');
  const view = await updatePage(env.context, { enabled: true, tokenRequired: true });
  assert.match(view.path, /^\/status\/sp-[0-9a-f]{32}$/);
  assert.equal(auditRows(env.context.db, 'status_page.update').length, 1);
});

test('rotate-token 事务化：hint 写失败时旧 token 仍可用（C9）', async (t) => {
  const env = await setupPage(t, { listen: true });
  const view = await updatePage(env.context, { enabled: true, tokenRequired: true });
  const token1 = await revealToken(env.context);
  env.context.db.exec(
    'CREATE TRIGGER b4_fail_hint_update BEFORE UPDATE ON settings ' +
      "WHEN NEW.key = 'monitor_status_page_token_hint' " +
      "BEGIN SELECT RAISE(ABORT, 'hint write failed'); END;",
  );
  const failed = await env.context.request(
    'POST',
    '/api/v1/status-pages/current/actions/rotate-token',
  );
  assert.equal(failed.statusCode, 500, failed.payload);
  assert.equal(auditRows(env.context.db, 'status_page.rotate_token').length, 0);
  assert.equal(await revealToken(env.context), token1);
  assertHtml200(await page(env, `${view.path}?token=${token1}`));

  env.context.db.exec('DROP TRIGGER b4_fail_hint_update');
  const rotated = await env.context.request(
    'POST',
    '/api/v1/status-pages/current/actions/rotate-token',
  );
  assert.equal(rotated.statusCode, 200, rotated.payload);
  assert.notEqual(await revealToken(env.context), token1);
});
