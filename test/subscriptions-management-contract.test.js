// P3 订阅管理端 9 条路由契约测试：真实 server.js + 本机 Sub-Store 桩引擎。
// 断言 method/path/auth/成功字段/错误码/审计 action 与访问密钥脱敏；不触网。
import assert from 'node:assert/strict';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';
import { startSubstoreStub } from './helpers/substore-stub-engine.js';

const TOKEN = 'mgmt-token-0123456789';
const NEW_TOKEN = 'mgmt-token-new-0123456789';

let stub = null;
let instance = null;

const ROUTES = [
  ['GET', '/api/substore/overview'],
  ['GET', '/api/substore/subscriptions'],
  ['POST', '/api/substore/subscriptions'],
  ['POST', '/api/substore/subscriptions/preview'],
  ['POST', '/api/substore/subscriptions/sample/link'],
  ['PATCH', '/api/substore/subscriptions/sample/enabled'],
  ['GET', '/api/substore/subscriptions/sample'],
  ['PUT', '/api/substore/subscriptions/sample'],
  ['DELETE', '/api/substore/subscriptions/sample'],
];

function seedSubscription(name, extra = {}) {
  stub.state.subscriptions.push({
    name,
    source: 'remote',
    url: `https://upstream.example/${name}`,
    ...extra,
  });
}

function resetStub() {
  stub.state.subscriptions = [];
  stub.state.collections = [];
  stub.state.behavior = null;
  stub.resetRequests();
}

function auditRows(action) {
  return instance.query.all(
    'SELECT action, target_type, target_name, detail FROM audit_logs WHERE action = ? ORDER BY id DESC',
    [action],
  );
}

test.before(async () => {
  stub = await startSubstoreStub();
  instance = await startSyntheticInstance({
    preload: false,
    env: { SUBSTORE_API_URL: stub.origin },
  });
  await instance.login();
});

test.after(async () => {
  if (instance) await instance.dispose();
  if (stub) await stub.close();
});

test.afterEach(() => resetStub());

test('9 条管理路由未登录一律 401，且不触发引擎请求', async () => {
  stub.resetRequests();
  for (const [method, pathname] of ROUTES) {
    const res = await instance.request(pathname, { method, auth: false });
    assert.equal(res.status, 401, `${method} ${pathname}`);
    assert.deepEqual(res.body, { error: { message: '请先登录', code: 'unauthorized' } });
  }
  assert.equal(stub.state.requests.length, 0);
});

test('overview / 列表成功响应：掩码访问密钥、不回传订阅地址', async () => {
  seedSubscription('alpha', { displayName: 'Alpha', tag: ['t1'] });
  const created = await instance.request('/api/substore/subscriptions', {
    method: 'POST',
    body: { name: 'with-token', url: 'https://upstream.example/token', accessToken: TOKEN },
  });
  assert.equal(created.status, 201);

  const overview = await instance.request('/api/substore/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.body.configured, true);
  assert.equal(overview.body.reachable, true);
  assert.ok(overview.body.subscriptions.some((item) => item.name === 'alpha'));

  const list = await instance.request('/api/substore/subscriptions');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body.items));
  const withToken = list.body.items.find((item) => item.name === 'with-token');
  assert.equal(withToken.hasAccessToken, true);
  assert.ok(withToken.accessTokenMask);
  assert.equal(withToken.url, undefined);
  assert.ok(!list.text.includes(TOKEN));
  assert.ok(!list.text.includes('https://upstream.example'));
});

test('创建订阅 201：字段与审计不含明文密钥，重复名称 409', async () => {
  const res = await instance.request('/api/substore/subscriptions', {
    method: 'POST',
    body: { name: 'created', url: 'https://upstream.example/created', accessToken: TOKEN },
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.subscription.name, 'created');
  assert.equal(res.body.subscription.hasAccessToken, true);
  assert.ok(res.body.subscription.accessTokenMask);
  assert.ok(!res.text.includes(TOKEN));

  const [audit] = auditRows('subscription.create');
  assert.equal(audit.target_type, 'subscription');
  assert.equal(audit.target_name, 'created');
  assert.ok(!audit.detail.includes(TOKEN));

  const duplicate = await instance.request('/api/substore/subscriptions', {
    method: 'POST',
    body: { name: 'created', url: 'https://upstream.example/created-2' },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error.message, '订阅「created」已存在');
  assert.equal(stub.requestsFor('/api/subs').filter((entry) => entry.method === 'POST').length, 1);
});

test('创建订阅 400：空名称/非法地址/密钥过短，均不写引擎', async () => {
  const cases = [
    {},
    { name: 'bad-url', url: 'not-a-url' },
    { name: 'bad-token', url: 'https://upstream.example/bad-token', accessToken: '123' },
  ];
  stub.resetRequests();
  for (const body of cases) {
    const res = await instance.request('/api/substore/subscriptions', { method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(stub.requestsFor('/api/subs').length, 0);
});

test('详情成功与 404；名称解码失败 400', async () => {
  seedSubscription('detail');
  const ok = await instance.request('/api/substore/subscriptions/detail');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.subscription.name, 'detail');
  assert.equal(ok.body.subscription.url, 'https://upstream.example/detail');

  const missing = await instance.request('/api/substore/subscriptions/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.message, '订阅「nope」不存在');

  const badName = await instance.request('/api/substore/subscriptions/%E0%A4%A');
  assert.equal(badName.status, 400);
  assert.equal(badName.body.error.message, '名称格式不正确');
});

test('预览成功返回 original/processed 数量；引擎失败映射 502', async () => {
  seedSubscription('preview');
  const ok = await instance.request('/api/substore/subscriptions/preview', {
    method: 'POST',
    body: { name: 'preview', url: 'https://upstream.example/preview' },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { originalCount: 2, processedCount: 1 });

  stub.setBehavior({ kind: 'http-error', status: 500, message: 'preview-broken' });
  const failed = await instance.request('/api/substore/subscriptions/preview', {
    method: 'POST',
    body: { name: 'preview', url: 'https://upstream.example/preview' },
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error.message, 'preview-broken');
});

test('复制链接：懒创建隐藏聚合、幂等复用、格式选项与审计细节', async () => {
  const created = await instance.request('/api/substore/subscriptions', {
    method: 'POST',
    body: { name: 'link-src', url: 'https://upstream.example/link-src', accessToken: TOKEN },
  });
  assert.equal(created.status, 201);
  const first = await instance.request('/api/substore/subscriptions/link-src/link', {
    method: 'POST',
    body: {},
  });
  assert.equal(first.status, 200, first.text);
  assert.match(first.body.url, /\/sub\/sub-[a-z0-9]{8}\?token=/);
  assert.ok(first.body.url.includes(encodeURIComponent(TOKEN)));
  assert.equal(first.body.hasAccessToken, true);
  assert.ok(first.body.link.id > 0);
  assert.equal(first.body.link.publicPath, `/sub/${first.body.link.slug}`);
  const hiddenRows = instance.query.all(
    'SELECT id, slug, hidden FROM aggregates WHERE kind = ? AND hidden = 1',
    ['substore'],
  );
  assert.equal(hiddenRows.length, 1);

  const second = await instance.request('/api/substore/subscriptions/link-src/link', {
    method: 'POST',
    body: { target: 'json', prettyYaml: true, includeUnsupportedProxy: true },
  });
  assert.equal(second.status, 200);
  assert.ok(second.body.url.includes(`/sub/${first.body.link.slug}?target=json`));
  assert.ok(second.body.url.includes('includeUnsupportedProxy=true'));
  assert.ok(second.body.url.includes('prettyYaml=true'));
  assert.equal(second.body.format.id, 'json');
  assert.equal(second.body.link.id, first.body.link.id);
  assert.equal(instance.query.all('SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 1')[0].n, 1);

  const audits = auditRows('subscription.link');
  assert.equal(audits.length, 2);
  assert.equal(JSON.parse(audits[0].detail).created, false);
  assert.equal(JSON.parse(audits[1].detail).created, true);
  assert.equal(JSON.parse(audits[0].detail).target, 'json');
  await instance.request('/api/substore/subscriptions/link-src', { method: 'DELETE' });
});

test('复制链接错误不产生副作用：未知订阅 404、非法格式/选项 400、停用 400', async () => {
  const missing = await instance.request('/api/substore/subscriptions/none/link', {
    method: 'POST',
    body: {},
  });
  assert.equal(missing.status, 404);

  seedSubscription('no-side-effect');
  const invalidTarget = await instance.request('/api/substore/subscriptions/no-side-effect/link', {
    method: 'POST',
    body: { target: 'not-a-format' },
  });
  assert.equal(invalidTarget.status, 400);
  assert.equal(invalidTarget.body.error.message, '不支持的订阅格式');
  const invalidOption = await instance.request('/api/substore/subscriptions/no-side-effect/link', {
    method: 'POST',
    body: { prettyYaml: 'yes' },
  });
  assert.equal(invalidOption.status, 400);
  assert.equal(instance.query.all('SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 1')[0].n, 0);

  await instance.request('/api/substore/subscriptions/no-side-effect/enabled', {
    method: 'PATCH',
    body: { enabled: false },
  });
  const disabled = await instance.request('/api/substore/subscriptions/no-side-effect/link', {
    method: 'POST',
    body: {},
  });
  assert.equal(disabled.status, 400);
  assert.equal(disabled.body.error.message, '代理订阅已停用，请先启用后再创建公开链接');
});

test('启停：400 非布尔、404 未知、成功写审计且影响列表', async () => {
  const invalid = await instance.request('/api/substore/subscriptions/any/enabled', {
    method: 'PATCH',
    body: { enabled: 'false' },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.message, '启用状态必须是布尔值');

  const missing = await instance.request('/api/substore/subscriptions/missing/enabled', {
    method: 'PATCH',
    body: { enabled: false },
  });
  assert.equal(missing.status, 404);

  seedSubscription('toggle');
  const disabled = await instance.request('/api/substore/subscriptions/toggle/enabled', {
    method: 'PATCH',
    body: { enabled: false },
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.subscription.enabled, false);
  const [audit] = auditRows('subscription.disable');
  assert.equal(audit.target_name, 'toggle');

  const list = await instance.request('/api/substore/subscriptions');
  assert.equal(list.body.items.find((item) => item.name === 'toggle').enabled, false);
});

test('更新订阅：改名联动隐藏链接与体检数据，oneTimeLink 仅此响应出现明文密钥', async () => {
  seedSubscription('old-name');
  const linkRes = await instance.request('/api/substore/subscriptions/old-name/link', {
    method: 'POST',
    body: {},
  });
  assert.equal(linkRes.status, 200);
  const linkSlug = linkRes.body.link.slug;

  const updated = await instance.request('/api/substore/subscriptions/old-name', {
    method: 'PUT',
    body: { name: 'new-name', accessToken: NEW_TOKEN },
  });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.body.subscription.name, 'new-name');
  assert.ok(updated.body.oneTimeLink.includes(`/sub/${linkSlug}?token=`));
  assert.ok(updated.body.oneTimeLink.includes(encodeURIComponent(NEW_TOKEN)));
  assert.ok(!JSON.stringify(updated.body.subscription).includes(NEW_TOKEN));

  const hidden = instance.query.all('SELECT config FROM aggregates WHERE kind = ? AND hidden = 1', [
    'substore',
  ]);
  assert.equal(hidden.length, 1);
  assert.deepEqual(JSON.parse(hidden[0].config).subscriptions, ['new-name']);

  const [audit] = auditRows('subscription.update');
  assert.equal(audit.target_name, 'new-name');
  assert.ok(!audit.detail.includes(NEW_TOKEN));
  const tokenChange = JSON.parse(audit.detail).changes.find(
    (change) => change.field === 'accessToken',
  );
  assert.equal(tokenChange.change, 'set');
  await instance.request('/api/substore/subscriptions/new-name', { method: 'DELETE' });
});

test('更新 404 透传引擎错误；改名撞已有名称 409', async () => {
  const missing = await instance.request('/api/substore/subscriptions/ghost', {
    method: 'PUT',
    body: { name: 'ghost-2' },
  });
  assert.equal(missing.status, 404);

  seedSubscription('one');
  seedSubscription('two');
  const conflict = await instance.request('/api/substore/subscriptions/one', {
    method: 'PUT',
    body: { name: 'two' },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.message, '订阅「two」已存在');
});

test('删除订阅：200 ok、清理隐藏链接、404 透传、审计记录', async () => {
  seedSubscription('delete-me');
  await instance.request('/api/substore/subscriptions/delete-me/link', {
    method: 'POST',
    body: {},
  });
  assert.equal(instance.query.all('SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 1')[0].n, 1);

  const deleted = await instance.request('/api/substore/subscriptions/delete-me', {
    method: 'DELETE',
  });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.body, { ok: true });
  assert.equal(instance.query.all('SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 1')[0].n, 0);
  const [audit] = auditRows('subscription.delete');
  assert.equal(audit.target_name, 'delete-me');

  const missing = await instance.request('/api/substore/subscriptions/delete-me', {
    method: 'DELETE',
  });
  assert.equal(missing.status, 404);
});

test('引擎不可达/异常时管理路由映射 502；未配置引擎映射 503', async () => {
  stub.setBehavior({ kind: 'raw', body: 'not-json' });
  const invalid = await instance.request('/api/substore/subscriptions');
  assert.equal(invalid.status, 502);
  assert.equal(invalid.body.error.message, '订阅返回格式异常');
  stub.setBehavior(null);

  const bare = await startSyntheticInstance({ preload: false });
  try {
    await bare.login();
    const res = await bare.request('/api/substore/subscriptions');
    assert.equal(res.status, 503);
    assert.equal(res.body.error.message, '订阅引擎尚未启动');
  } finally {
    await bare.dispose();
  }
});
