import {
  cleanupWorld,
  createHandlerWorld,
  createMonitorStatusPageHandler,
  createScopedStore,
  makeResponse,
  PROCESS_PREFIX,
  resetPingCapabilityForTest,
  resetStatusPageSettings,
  store,
  uniqueName,
} from './helpers/monitor-services-world.js';
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

const page = createMonitorStatusPageHandler({ store: createScopedStore() });

afterEach(() => {
  resetStatusPageSettings();
});

async function render(world, pathname, { method = 'GET', token = '', headerToken = '' } = {}) {
  const query = new URLSearchParams(token ? { token } : {});
  const response = makeResponse();
  const req = { method, headers: headerToken ? { 'x-access-token': headerToken } : {} };
  await page(req, response, pathname, query);
  return response;
}

async function enablePage(world, extra = {}) {
  const response = await world.call('handleUpdateStatusPage', {
    body: { enabled: true, ...extra },
    method: 'PUT',
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function createMonitor(world, { label, group = '', status = 'up' }) {
  const response = await world.call('handleCreateMonitor', {
    body: { name: uniqueName(label), type: 'http', target: `http://10.9.8.7:8123/${label}`, group },
  });
  assert.equal(response.status, 201);
  const id = response.json().monitor.id;
  if (status === 'up' || status === 'down') {
    const row = store.getMonitorRow(id);
    store.applyProbeResult({
      monitorId: id,
      targetVersion: row.target_version,
      status,
      checkedAt: new Date().toISOString(),
      responseMs: status === 'up' ? 12 : null,
      attempts: 1,
      errorType: status === 'up' ? '' : 'refused',
      httpStatus: status === 'up' ? 200 : 0,
      certExpiresAt: null,
      redirects: 0,
    });
  }
  return id;
}

test('状态页：默认关闭/未知 slug/非 GET 统一 404 且 no-store、无 ETag/CORS', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    assert.equal((await render(world, '/status-page/sp-anything')).status, 404);
    const state = await enablePage(world);
    assert.match(state.path, /^\/status-page\/sp-[0-9a-f]{32}$/);
    const unknown = await render(world, '/status-page/sp-unknown');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.headers['cache-control'], 'no-store');
    assert.equal(unknown.headers['content-type'], 'text/html; charset=utf-8');
    const post = await render(world, state.path, { method: 'POST' });
    assert.equal(post.status, 404);
    const oldPath = await render(world, '/status/family-slug');
    assert.equal(oldPath.status, 404);
    for (const response of [unknown, post, oldPath]) {
      assert.equal(response.headers.etag, undefined);
      assert.equal(response.headers['last-modified'], undefined);
      assert.equal(response.headers['access-control-allow-origin'], undefined);
    }
    assert.equal(unknown.body, post.body, '所有未授权 404 使用同一 body');
  } finally {
    cleanupWorld();
  }
});

test('状态页：启用后渲染分组/状态/可用率/心跳条，排除暂停与不支持，无目标', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const marker = `page-${Math.random().toString(36).slice(2, 9)}`;
    const upId = await createMonitor(world, { label: 'up-a', group: 'B组', status: 'up' });
    const downId = await createMonitor(world, { label: 'down-b', group: 'B组', status: 'down' });
    const looseId = await createMonitor(world, { label: 'loose-c', group: '', status: 'up' });
    const pausedId = await createMonitor(world, { label: 'paused-d', group: 'A组', status: 'up' });
    const unsupportedId = await createMonitor(world, { label: 'unsupported-e', group: 'A组' });
    await world.call('handlePauseMonitor', { params: [String(pausedId)] });
    store.markMonitorUnsupported(unsupportedId, new Date().toISOString());
    const row = store.getMonitorRow(upId);
    store.updateMonitorRow(upId, {
      last_notified_detail: `secret ${marker}`,
      last_error_type: 'secret-error',
    });
    assert.ok(row.id);
    const state = await enablePage(world);
    const result = await render(world, state.path);
    assert.equal(result.status, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.equal(
      result.headers['content-security-policy'],
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    );
    assert.equal(result.headers['referrer-policy'], 'no-referrer');
    assert.equal(result.headers['x-robots-tag'], 'noindex, nofollow');
    assert.equal(result.headers.etag, undefined);
    assert.match(result.body, /B组/);
    assert.match(result.body, /未分组/);
    assert.ok(result.body.indexOf('B组') < result.body.indexOf('未分组'), '未分组最后');
    const items = [upId, downId, looseId];
    for (const id of items) {
      const name = store.getMonitorRow(id).name;
      assert.ok(result.body.includes(name), `应显示 ${name}`);
    }
    assert.ok(result.body.includes('离线'));
    assert.ok(result.body.includes('%'));
    assert.ok(result.body.includes('hb up'));
    assert.ok(result.body.includes('hb down'));
    assert.ok(!result.body.includes(store.getMonitorRow(pausedId).name));
    assert.ok(!result.body.includes(store.getMonitorRow(unsupportedId).name));
    for (const forbidden of ['10.9.8.7', '8123', 'http://', 'secret-error', marker]) {
      assert.equal(result.body.includes(forbidden), false, `页面不应包含 ${forbidden}`);
    }
    const head = await render(world, state.path, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
  } finally {
    cleanupWorld();
  }
});

test('状态页：token 校验、header 方式、轮换与重置立即失效、审计不含 token/slug', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    await createMonitor(world, { label: 'token-view', status: 'up' });
    const state = await enablePage(world, { tokenRequired: true });
    assert.equal(state.tokenRequired, true);
    const tokenResponse = await world.call('handleViewStatusPageToken', { method: 'POST' });
    assert.equal(tokenResponse.status, 200);
    const token = tokenResponse.json().token;
    assert.match(token, /^spt_[A-Za-z0-9]{32}$/);
    assert.equal((await render(world, state.path)).status, 404);
    assert.equal((await render(world, state.path, { token: 'wrong' })).status, 404);
    assert.equal((await render(world, state.path, { token })).status, 200);
    assert.equal((await render(world, state.path, { headerToken: token })).status, 200);
    const rotated = await world.call('handleRotateStatusPageToken', { method: 'POST' });
    assert.equal(rotated.status, 200);
    assert.equal((await render(world, state.path, { token })).status, 404, '旧 token 立即失效');
    const newToken = (await world.call('handleViewStatusPageToken', { method: 'POST' })).json()
      .token;
    assert.notEqual(newToken, token);
    assert.equal((await render(world, state.path, { token: newToken })).status, 200);
    const reset = await world.call('handleResetStatusPageSlug', { method: 'POST' });
    const newPath = reset.json().path;
    assert.notEqual(newPath, state.path);
    assert.equal((await render(world, state.path, { token: newToken })).status, 404);
    assert.equal((await render(world, newPath, { token: newToken })).status, 200);
    const actions = world.audits.map((entry) => entry.action);
    for (const action of [
      'monitor.status_page.update',
      'monitor.status_page.token.view',
      'monitor.status_page.rotate',
      'monitor.status_page.reset',
    ]) {
      assert.ok(actions.includes(action), `应写审计 ${action}`);
    }
    const auditText = JSON.stringify(world.audits);
    assert.equal(auditText.includes(token), false);
    assert.equal(auditText.includes(newToken), false);
    assert.equal(auditText.includes(newPath.split('/').pop()), false);
  } finally {
    cleanupWorld();
  }
});

test('状态页：名称/分组 XSS 转义，无可显示监控显示暂无监控', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const state = await enablePage(world);
    const empty = await render(world, state.path);
    assert.equal(empty.status, 200);
    assert.match(empty.body, /暂无监控/);
    const xssName = `${PROCESS_PREFIX}<script>`;
    const created = await world.call('handleCreateMonitor', {
      body: {
        name: xssName,
        group: '<img src=x>',
        type: 'http',
        target: 'http://10.9.8.7:8123/xss',
      },
    });
    assert.equal(created.status, 201);
    const id = created.json().monitor.id;
    const row = store.getMonitorRow(id);
    store.applyProbeResult({
      monitorId: id,
      targetVersion: row.target_version,
      status: 'up',
      checkedAt: new Date().toISOString(),
      responseMs: 1,
      attempts: 1,
      errorType: '',
      httpStatus: 200,
      certExpiresAt: null,
      redirects: 0,
    });
    const result = await render(world, state.path);
    assert.equal(result.status, 200);
    assert.equal(result.body.includes('<script>'), false);
    assert.equal(result.body.includes('<img src=x>'), false);
    assert.ok(result.body.includes('&lt;script&gt;'));
    assert.ok(result.body.includes('&lt;img'));
  } finally {
    resetPingCapabilityForTest();
    cleanupWorld();
  }
});
