import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * 历史版本 2.5.0 巡检 / 工具 diff / 通知 / Token 工具范围。
 *
 * 全部使用临时 DATA_DIR、127.0.0.1 随机端口上游与本地通知通道；
 * 不访问外网、不写仓库 data/、不真实外发通知。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-250-check-'));
process.env.DATA_DIR = dataDir;
process.env.ADMIN_PASSWORD = '';
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
process.env.SUB_DECK_MCP_SCHEDULER = '0';

const mcp = await import('../src/mcp.js');
const notifications = await import('../src/notifications.js');
const check = await import('../src/modules/mcp/check.js');
const tokenScope = await import('../src/modules/mcp/token-scope.js');
const patrol = await import('../src/modules/mcp/patrol.js');
const { db } = await import('../src/db.js');

let slugSeq = 0;

test.after(() => {
  notifications.resetNotificationTimingForTest();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ------------------------------ 测试工具 ------------------------------ */

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
}

function sendJson(res, payload, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function tool(name) {
  return {
    name,
    description: `工具 ${name}`,
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    annotations: { readOnlyHint: /^(get|list|read|search)/.test(name) },
  };
}

function createMcpMockHandler(state) {
  return async (req, res) => {
    const body = await readBody(req);
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (message.method === 'initialize') {
      state.initCount += 1;
      if (state.mode === 'bad') {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(`upstream down ${state.secret} http://127.0.0.1/internal`);
        return;
      }
      sendJson(
        res,
        rpcResult(message.id, {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'mock-250', version: '1.0.0' },
        }),
      );
      return;
    }
    if (message.method === 'notifications/initialized') {
      res.writeHead(202).end();
      return;
    }
    if (message.method === 'tools/list') {
      state.listCount += 1;
      if (state.mode === 'toolsError') {
        sendJson(res, {
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32603, message: state.errorMessage || `list failed ${state.secret}` },
        });
        return;
      }
      if (state.toolsDelayMs) await delay(state.toolsDelayMs);
      sendJson(res, rpcResult(message.id, { tools: state.tools }));
      return;
    }
    if (message.method === 'tools/call') {
      state.callCount += 1;
      state.calls.push(message.params);
      sendJson(
        res,
        rpcResult(message.id, { content: [{ type: 'text', text: String(message.params?.name) }] }),
      );
      return;
    }
    res.writeHead(202).end();
  };
}

/** 可切换正常 / tools/list 失败 / initialize 500 / 工具列表延迟的上游。 */
async function startMcpMock({ tools = ['get__a', 'write__b'], toolsDelayMs = 0 } = {}) {
  const state = {
    tools: tools.map(tool),
    mode: 'normal',
    toolsDelayMs,
    initCount: 0,
    listCount: 0,
    callCount: 0,
    calls: [],
    secret: 'mock-secret-token-should-not-leak',
  };
  const server = http.createServer(createMcpMockHandler(state));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    state,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function createResource(mock, label, extra = {}) {
  slugSeq += 1;
  return mcp.createMcpServer({
    name: `${label} ${slugSeq}`,
    slug: `mw-250-${slugSeq}`,
    transport: 'http',
    url: `${mock.url}/mcp`,
    allowPrivate: true,
    directEnabled: true,
    timeout: 2,
    ...extra,
  });
}

async function startWebhook() {
  const bodies = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    bodies.push(JSON.parse(body));
    sendJson(res, { ok: true });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    bodies,
    url: `http://127.0.0.1:${port}/notify`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function eventStateCount(eventType, eventKey) {
  return Number(
    db
      .prepare(
        'SELECT COUNT(*) AS n FROM notification_event_state WHERE event_type = ? AND event_key = ?',
      )
      .get(eventType, eventKey).n,
  );
}

function failedDeliveries() {
  return notifications
    .listDeliveries({ limit: 100 })
    .items.filter((item) => item.eventType === 'mcp_check_failed');
}

/* --------------------------- 巡检与工具 diff --------------------------- */

test('完整检查计算 diff、替换缓存；删除工具清理开关且新增默认关闭', async () => {
  const mock = await startMcpMock({ tools: ['get__a', 'write__b'] });
  try {
    const server = createResource(mock, 'diff 资源');
    const first = await check.checkMcpServer(server.id);
    assert.equal(first.result.status, 'on');
    assert.deepEqual(first.diff, {
      added: ['get__a', 'write__b'],
      removed: [],
      toolCount: 2,
    });
    assert.deepEqual(first.result.diff, first.diff, 'diff 同时出现在顶层与 result 内');
    assert.deepEqual(
      mcp.getToolCache('resource', server.id).tools.map((item) => item.name),
      ['get__a', 'write__b'],
    );

    mcp.saveResourceToolPrefs(server.id, { tools: { get__a: true, write__b: true } });
    mock.state.tools = [tool('get__a'), tool('new__tool')];
    const second = await check.checkMcpServer(server.id);
    assert.deepEqual(second.diff, {
      added: ['new__tool'],
      removed: ['write__b'],
      toolCount: 2,
    });
    const prefs = db
      .prepare('SELECT tool_name FROM mcp_tool_prefs WHERE server_id = ? ORDER BY tool_name')
      .all(server.id)
      .map((row) => row.tool_name);
    assert.deepEqual(prefs, ['get__a'], '删除工具时清理对应开关');
    const config = await mcp.getResourceToolsConfig(server.id);
    assert.equal(config.tools.find((item) => item.name === 'new__tool').enabled, false);

    const unchanged = await check.checkMcpServer(server.id);
    assert.deepEqual(unchanged.diff, { added: [], removed: [], toolCount: 2 });

    db.prepare('UPDATE mcp_servers SET enabled = 0 WHERE id = ?').run(server.id);
    const disabledConfig = await mcp.getResourceToolsConfig(server.id);
    assert.ok(disabledConfig.tools.length > 0);
    assert.ok(
      disabledConfig.tools.every(
        (item) => item.available === false && item.unavailableReason === '资源停用',
      ),
    );
  } finally {
    await mock.close();
  }
});

test('warn / bad 不覆盖旧缓存与开关，只更新检查状态和错误码', async () => {
  const mock = await startMcpMock({ tools: ['get__a', 'write__b'] });
  try {
    const server = createResource(mock, '异常资源');
    await check.checkMcpServer(server.id);
    mcp.saveResourceToolPrefs(server.id, { tools: { get__a: true, write__b: true } });

    mock.state.mode = 'toolsError';
    const warn = await check.checkMcpServer(server.id);
    assert.equal(warn.result.status, 'warn');
    assert.equal(warn.diff, null);
    assert.ok(warn.result.errorCode);
    let row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(server.id);
    assert.equal(row.last_check_status, 'warn');
    assert.equal(row.last_error_code, warn.result.errorCode);
    assert.ok(row.last_check_at);
    assert.deepEqual(
      mcp.getToolCache('resource', server.id).tools.map((item) => item.name),
      ['get__a', 'write__b'],
      'warn 保留旧缓存',
    );
    assert.equal(
      Number(
        db.prepare('SELECT COUNT(*) AS n FROM mcp_tool_prefs WHERE server_id = ?').get(server.id).n,
      ),
      2,
      'warn 保留旧开关',
    );

    mock.state.mode = 'bad';
    const bad = await check.checkMcpServer(server.id);
    assert.equal(bad.result.status, 'bad');
    assert.equal(bad.diff, null);
    row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(server.id);
    assert.equal(row.last_check_status, 'bad');
    assert.equal(row.last_error_code, bad.result.errorCode);
    assert.equal(mcp.getToolCache('resource', server.id).tools.length, 2);

    mock.state.mode = 'normal';
    const recovered = await check.checkMcpServer(server.id);
    assert.equal(recovered.result.status, 'on');
    row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(server.id);
    assert.equal(row.last_check_status, 'on');
    assert.equal(row.last_error_code, '');
    assert.equal(row.last_error, '');
  } finally {
    await mock.close();
  }
});

test('聚合成员检查计算 diff 并清理成员开关，批量结果逐项带 diff', async () => {
  const mock = await startMcpMock({ tools: ['get__a', 'write__b'] });
  try {
    const aggregation = mcp.createMcpAggregation({
      name: '聚合 diff',
      slug: `agg-250-${slugSeq + 1}`,
    });
    const member = mcp.createAggregationServer(aggregation.id, {
      name: '成员 diff',
      slug: 'member-diff',
      transport: 'http',
      url: `${mock.url}/mcp`,
      allowPrivate: true,
      timeout: 2,
    });
    const first = await check.checkAggregationServer(aggregation.id, member.id);
    assert.deepEqual(first.diff.added, ['get__a', 'write__b']);
    mcp.saveAggregationToolPrefs(aggregation.id, {
      tools: { [`${member.slug}__get__a`]: true, [`${member.slug}__write__b`]: true },
    });

    mock.state.tools = [tool('get__a'), tool('later__tool')];
    const batch = await check.checkAllAggregationServers(aggregation.id);
    assert.equal(batch.results.length, 1);
    assert.deepEqual(batch.results[0].diff, {
      added: ['later__tool'],
      removed: ['write__b'],
      toolCount: 2,
    });
    assert.deepEqual(batch.results[0].result.diff, batch.results[0].diff);
    const prefs = db
      .prepare(
        'SELECT tool_name FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ? ORDER BY tool_name',
      )
      .all(aggregation.id, member.id)
      .map((row) => row.tool_name);
    assert.deepEqual(prefs, ['get__a']);
    const row = db
      .prepare(
        'SELECT last_check_status, last_error_code FROM mcp_aggregation_servers WHERE id = ?',
      )
      .get(member.id);
    assert.equal(row.last_check_status, 'on');
    assert.equal(row.last_error_code, '');

    db.prepare('UPDATE mcp_aggregation_servers SET enabled = 0 WHERE id = ?').run(member.id);
    const disabledConfig = await mcp.getAggregationToolsConfig(aggregation.id);
    assert.ok(disabledConfig.tools.length > 0);
    assert.ok(
      disabledConfig.tools.every(
        (item) => item.available === false && item.unavailableReason === '成员停用',
      ),
    );
  } finally {
    await mock.close();
  }
});

/* ------------------------------- 通知 ------------------------------- */

test('mcp_check_failed 去重、恢复清状态、正文只含白名单字段', async () => {
  const mock = await startMcpMock({ tools: ['get__a'] });
  const webhook = await startWebhook();
  const original = createResource(mock, '通知资源');
  notifications.setNotificationTimingForTest({ timeoutMs: 1000, retryDelaysMs: [0] });
  const channel = notifications.createChannel({
    name: '本地巡检通道',
    type: 'webhook',
    enabled: true,
    allowPrivate: true,
    url: webhook.url,
    events: ['mcp_check_failed', 'mcp_tools_changed'],
  });
  const key = `resource:${original.id}`;
  try {
    mock.state.mode = 'bad';
    await check.checkMcpServer(original.id);
    assert.ok(await notifications.waitForNotificationsIdle());
    assert.equal(eventStateCount('mcp_check_failed', key), 1);
    let deliveries = failedDeliveries();
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].channelId, channel.id);
    assert.equal(webhook.bodies.length, 1);
    const failure = webhook.bodies[0];
    assert.equal(failure.event, 'mcp_check_failed');
    assert.match(failure.message, /类别：连接失败/);
    assert.match(failure.message, /工具数：0/);
    assert.equal(failure.message.includes('127.0.0.1'), false, '正文不得含 host/URL');
    assert.equal(failure.message.includes(mock.state.secret), false, '正文不得含上游错误原文');
    assert.equal(failure.message.includes('/mcp'), false);

    await check.checkMcpServer(original.id);
    assert.ok(await notifications.waitForNotificationsIdle());
    assert.equal(failedDeliveries().length, 1, '24 小时事件状态内重复失败不再发送');

    mock.state.mode = 'normal';
    await check.checkMcpServer(original.id);
    assert.equal(eventStateCount('mcp_check_failed', key), 0, '恢复后清理事件状态');

    // 渠道级去重窗口（默认 10 分钟）独立于事件状态；模拟窗口已过再验证重新告警。
    db.prepare('UPDATE notification_deliveries SET created_at = ?').run('2000-01-01T00:00:00.000Z');
    mock.state.mode = 'bad';
    await check.checkMcpServer(original.id);
    assert.ok(await notifications.waitForNotificationsIdle());
    assert.equal(eventStateCount('mcp_check_failed', key), 1);
    assert.equal(
      webhook.bodies.filter((body) => body.event === 'mcp_check_failed').length,
      2,
      '渠道去重窗口过后可重新告警',
    );
  } finally {
    notifications.deleteChannel(channel.id);
    await webhook.close();
    await mock.close();
  }
});

test('mcp_tools_changed 按 diff 摘要区分事件、正文截断工具名', async () => {
  const mock = await startMcpMock({ tools: ['get__a', 'write__b'] });
  const webhook = await startWebhook();
  notifications.setNotificationTimingForTest({ timeoutMs: 1000, retryDelaysMs: [0] });
  const resource = createResource(mock, '变更资源');
  const channel = notifications.createChannel({
    name: '本地变更通道',
    type: 'webhook',
    enabled: true,
    allowPrivate: true,
    url: webhook.url,
    events: ['mcp_tools_changed'],
  });
  try {
    await check.checkMcpServer(resource.id);
    assert.ok(await notifications.waitForNotificationsIdle());
    const first = webhook.bodies.filter((body) => body.event === 'mcp_tools_changed');
    assert.equal(first.length, 1);
    assert.match(first[0].message, /新增 2 个工具（默认关闭）/);
    assert.equal(first[0].message.includes('127.0.0.1'), false);

    // 模拟渠道去重窗口已过，验证不同 diff 产生不同事件状态键。
    db.prepare('UPDATE notification_deliveries SET created_at = ?').run('2000-01-01T00:00:00.000Z');
    mock.state.tools = [tool('get__a'), tool('next__tool')];
    await check.checkMcpServer(resource.id);
    assert.ok(await notifications.waitForNotificationsIdle());
    const states = db
      .prepare(
        "SELECT event_key FROM notification_event_state WHERE event_type = 'mcp_tools_changed' ORDER BY event_key",
      )
      .all()
      .map((row) => row.event_key)
      .filter((state) => state.startsWith(`resource:${resource.id}:`));
    assert.equal(states.length, 2, '不同 diff 使用不同事件键');
    assert.ok(states.every((state) => state.startsWith(`resource:${resource.id}:`)));
    assert.notEqual(states[0], states[1]);
    const bodies = webhook.bodies.filter((body) => body.event === 'mcp_tools_changed');
    assert.equal(bodies.length, 2);
    assert.match(bodies[1].message, /删除 1 个工具（开关已清理）/);
    assert.match(bodies[1].message, /next__tool/);

    const before = bodies.length;
    await check.checkMcpServer(resource.id);
    assert.ok(await notifications.waitForNotificationsIdle());
    assert.equal(
      webhook.bodies.filter((body) => body.event === 'mcp_tools_changed').length,
      before,
      '无变化不派发',
    );
  } finally {
    notifications.deleteChannel(channel.id);
    await webhook.close();
    await mock.close();
  }
});

test('停用与删除对象清理失败事件状态，重新启用后可再次告警', async () => {
  const mock = await startMcpMock({ tools: ['get__a'] });
  const resource = createResource(mock, '停用资源');
  const key = `resource:${resource.id}`;
  notifications.setNotificationTimingForTest({ timeoutMs: 1000, retryDelaysMs: [0] });
  try {
    const channel = notifications.createChannel({
      name: '停用测试通道',
      type: 'webhook',
      enabled: true,
      allowPrivate: true,
      url: 'http://127.0.0.1:9/notify',
      events: ['mcp_check_failed'],
    });
    try {
      mock.state.mode = 'bad';
      await check.checkMcpServer(resource.id);
      assert.ok(await notifications.waitForNotificationsIdle());
      assert.equal(eventStateCount('mcp_check_failed', key), 1);

      mcp.updateMcpServer(resource.id, { enabled: false });
      assert.equal(eventStateCount('mcp_check_failed', key), 0, '停用清理事件状态');

      db.prepare('UPDATE notification_deliveries SET created_at = ?').run(
        '2000-01-01T00:00:00.000Z',
      );
      mock.state.mode = 'normal';
      await check.checkMcpServer(resource.id);
      mock.state.mode = 'bad';
      await check.checkMcpServer(resource.id);
      assert.ok(await notifications.waitForNotificationsIdle());
      assert.equal(eventStateCount('mcp_check_failed', key), 1, '重新启用后可再次派发');

      mcp.deleteMcpServer(resource.id);
      assert.equal(eventStateCount('mcp_check_failed', key), 0, '删除清理事件状态');
    } finally {
      notifications.deleteChannel(channel.id);
    }
  } finally {
    await mock.close();
  }
});

test('last_error 落库前脱敏：URL/host/授权头/token/IP 不落库，通知正文仍为白名单', async () => {
  const mock = await startMcpMock({ tools: ['get__a'] });
  const webhook = await startWebhook();
  notifications.setNotificationTimingForTest({ timeoutMs: 1000, retryDelaysMs: [0] });
  const resource = createResource(mock, '脱敏资源');
  const channel = notifications.createChannel({
    name: '本地脱敏通道',
    type: 'webhook',
    enabled: true,
    allowPrivate: true,
    url: webhook.url,
    events: ['mcp_check_failed'],
  });
  const leakSecret = 'mock-secret-abc-123';
  mock.state.errorMessage =
    `list failed http://127.0.0.1:9/internal/mcp Authorization: Bearer ${leakSecret} ` +
    `token=${leakSecret} 10.0.0.5:8080 host.example:8443`;
  try {
    mock.state.mode = 'toolsError';
    const result = await check.checkMcpServer(resource.id);
    assert.equal(result.result.status, 'warn');
    assert.equal(result.result.errorCode, 'upstream_protocol_error');
    assert.ok(await notifications.waitForNotificationsIdle());

    const row = db
      .prepare('SELECT last_error, last_error_code FROM mcp_servers WHERE id = ?')
      .get(resource.id);
    assert.equal(row.last_error_code, 'upstream_protocol_error', 'errorCode 保持稳定类别');
    assert.ok(row.last_error.length > 0);
    assert.ok(row.last_error.length <= 200, 'last_error 截断到 200 字符');
    assert.equal(
      check.sanitizeCheckError('x'.repeat(260)).length,
      200,
      'sanitizeCheckError 截断到 200 字符',
    );
    for (const raw of [leakSecret, '127.0.0.1', '/internal/mcp', '10.0.0.5', 'host.example']) {
      assert.equal(row.last_error.includes(raw), false, `last_error 不得含 ${raw}`);
    }
    assert.match(row.last_error, /\[URL\]/);
    assert.match(row.last_error, /\[REDACTED\]/);
    assert.equal(result.result.error, row.last_error, '手动检查响应与落库同源脱敏');

    const failure = webhook.bodies.find((body) => body.event === 'mcp_check_failed');
    assert.ok(failure, '失败通知仍应发送');
    assert.match(failure.message, /类别：协议不兼容/);
    assert.equal(failure.message.includes(leakSecret), false);
    assert.equal(failure.message.includes('127.0.0.1'), false);
  } finally {
    notifications.deleteChannel(channel.id);
    await webhook.close();
    await mock.close();
  }
});

/* --------------------------- Token 工具范围 --------------------------- */

function expectScopeError(scope, code) {
  assert.throws(
    () => tokenScope.assertMcpTokenToolScope(scope),
    (err) => err.status === 400 && err.extra?.code === code && err.extra?.field === 'toolScope',
    `${code} 必须映射到 toolScope`,
  );
}

test('资源 Token 工具范围：未知/未启用拒绝，内置不做校验', async () => {
  const mock = await startMcpMock({ tools: ['get__a', 'write__b'] });
  try {
    const resource = createResource(mock, '范围资源');
    await check.checkMcpServer(resource.id);
    mcp.saveResourceToolPrefs(resource.id, { tools: { get__a: true, write__b: false } });
    const base = { endpointType: 'resource', endpointId: resource.id };
    assert.deepEqual(tokenScope.assertMcpTokenToolScope({ ...base, toolScope: ['get__a'] }), [
      'get__a',
    ]);
    assert.deepEqual(tokenScope.assertMcpTokenToolScope({ ...base, toolScope: [] }), []);
    expectScopeError({ ...base, toolScope: ['write__b'] }, 'tool_disabled');
    expectScopeError({ ...base, toolScope: ['nope'] }, 'unknown_tool');
    assert.deepEqual(
      tokenScope.assertMcpTokenToolScope({
        endpointType: 'resource',
        endpointId: 0,
        toolScope: ['anything'],
      }),
      ['anything'],
      '内置 Token 不做存在性校验',
    );
  } finally {
    await mock.close();
  }
});

test('聚合 Token 工具范围：成员工具未知/未启用拒绝', async () => {
  const mock = await startMcpMock({ tools: ['get__a', 'write__b'] });
  try {
    const aggregation = mcp.createMcpAggregation({
      name: '范围聚合',
      slug: `scope-agg-${slugSeq + 1}`,
    });
    const member = mcp.createAggregationServer(aggregation.id, {
      name: '范围成员',
      slug: 'scope-member',
      transport: 'http',
      url: `${mock.url}/mcp`,
      allowPrivate: true,
      timeout: 2,
    });
    await check.checkAggregationServer(aggregation.id, member.id);
    mcp.saveAggregationToolPrefs(aggregation.id, { tools: { [`${member.slug}__get__a`]: true } });
    const base = { endpointType: 'aggregation', endpointId: aggregation.id };
    assert.deepEqual(
      tokenScope.assertMcpTokenToolScope({
        ...base,
        toolScope: [`${member.slug}__get__a`],
      }),
      [`${member.slug}__get__a`],
    );
    expectScopeError({ ...base, toolScope: [`${member.slug}__write__b`] }, 'tool_disabled');
    expectScopeError({ ...base, toolScope: ['unknown__get__a'] }, 'unknown_tool');
  } finally {
    await mock.close();
  }
});

/* ------------------------------ 巡检调度 ------------------------------ */

test('巡检单轮不可重入，定时器 5 分钟且 unref，可由环境变量关闭', async () => {
  const mock = await startMcpMock({ tools: ['get__a'], toolsDelayMs: 200 });
  try {
    // 只保留本轮资源启用，避免前面的测试对象参与巡检。
    db.prepare('UPDATE mcp_servers SET enabled = 0').run();
    db.prepare('UPDATE mcp_aggregations SET enabled = 0').run();
    const resource = createResource(mock, '巡检资源');

    const first = patrol.runMcpPatrolOnce();
    const second = await patrol.runMcpPatrolOnce();
    assert.equal(second, false, '上一轮未结束应直接跳过');
    assert.equal(await first, true);
    assert.equal(mock.state.initCount, 1, '并发触发只检查一次');
    const row = db
      .prepare('SELECT last_check_status FROM mcp_servers WHERE id = ?')
      .get(resource.id);
    assert.equal(row.last_check_status, 'on');

    assert.equal(patrol.startMcpBackgroundRefresh(), null, '环境变量关闭时不注册定时器');
    delete process.env.SUB_DECK_MCP_SCHEDULER;
    const timer = patrol.startMcpBackgroundRefresh();
    try {
      assert.ok(timer);
      assert.equal(timer._idleTimeout, 5 * 60 * 1000);
      assert.equal(timer.hasRef(), false, '定时器必须 unref');
    } finally {
      clearInterval(timer);
      process.env.SUB_DECK_MCP_SCHEDULER = '0';
    }
  } finally {
    await mock.close();
  }
});
