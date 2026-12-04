import {
  cleanupWorld,
  createChannel,
  createHandlerWorld,
  processStatusNotification,
  setNotificationTimingForTest,
  startHttpServer,
  store,
  uniqueName,
  waitFor,
  waitForNotificationsIdle,
} from './helpers/monitor-services-world.js';
import assert from 'node:assert/strict';
import test from 'node:test';

async function setupMonitor(world, label, group = '核心') {
  const marker = `secret-${Math.random().toString(36).slice(2, 10)}`;
  const response = await world.call('handleCreateMonitor', {
    body: {
      name: uniqueName(label),
      group,
      type: 'http',
      target: `http://10.9.8.7:8123/${marker}?q=${marker}`,
      // 2.10.1 起新建默认通知关闭；本文件验证通知链路，显式开启。
      notifyEnabled: true,
    },
  });
  assert.equal(response.status, 201);
  return { id: response.json().monitor.id, marker };
}

async function setupWebhook({ status = 200, events = ['service_down', 'service_recovered'] } = {}) {
  const requests = [];
  const server = await startHttpServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      requests.push({ url: req.url, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end('{}');
    });
  }, '127.0.0.1');
  createChannel({
    name: uniqueName('hook'),
    type: 'webhook',
    url: `${server.url}/hook`,
    events,
    enabled: true,
  });
  return { server, requests };
}

function rowOf(id) {
  return store.getMonitorRow(id);
}

const DOWN = { errorType: 'refused', responseMs: null };
const UP = { responseMs: 8, errorType: '' };

function step(id, prevStatus, nextStatus, result, nowMs, deps) {
  return processStatusNotification({
    monitor: rowOf(id),
    prevStatus,
    nextStatus,
    result,
    nowMs,
    deps,
  });
}

test('通知：未订阅渠道 0 请求、开关关闭不发', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  const unsubscribed = await setupWebhook({ events: ['source_sync_failed'] });
  try {
    const { id } = await setupMonitor(world, 'notify-unsub');
    const outcome = await step(id, 'pending', 'down', DOWN, Date.now());
    assert.equal(outcome.result, 'skipped');
    await waitForNotificationsIdle(3000);
    assert.equal(unsubscribed.requests.length, 0);
    assert.equal(rowOf(id).last_notify_result, 'skipped');
    store.updateMonitorRow(id, { notify_enabled: 0 });
    const disabled = await step(id, 'pending', 'down', DOWN, Date.now() + 120_000);
    assert.equal(disabled.result, 'skipped');
    await waitForNotificationsIdle(3000);
    assert.equal(unsubscribed.requests.length, 0);
  } finally {
    await unsubscribed.server.close();
    cleanupWorld();
  }
});

test('通知：订阅后 pending→down 发离线且正文不含目标', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  const subscribed = await setupWebhook();
  try {
    const { id, marker } = await setupMonitor(world, 'notify-send');
    const outcome = await step(id, 'pending', 'down', DOWN, Date.now());
    assert.equal(outcome.result, 'success');
    await waitForNotificationsIdle(5000);
    assert.equal(subscribed.requests.length, 1);
    const payload = JSON.parse(subscribed.requests[0].body);
    assert.equal(payload.event, 'service_down');
    assert.match(payload.title, /服务离线/);
    assert.match(payload.message, /离线/);
    assert.match(payload.message, /连接被拒绝/);
    assert.match(payload.message, /核心/);
    for (const forbidden of [marker, '10.9.8.7', '8123', 'http://']) {
      assert.equal(payload.message.includes(forbidden), false, `正文不应包含 ${forbidden}`);
    }
    const success = await waitFor(() => {
      const row = rowOf(id);
      return row.last_notify_result === 'success' ? row : null;
    });
    assert.ok(success);
  } finally {
    await subscribed.server.close();
    cleanupWorld();
  }
});

test('通知：pending→down / down→up / 同状态不重复；60 秒冷却后补发', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const { id } = await setupMonitor(world, 'notify-matrix');
    const dispatchCalls = [];
    const deps = {
      dispatch: (payload) => {
        dispatchCalls.push(payload);
        return { matched: 1, queued: 1, deduped: false };
      },
      skipOutcome: true,
    };
    const t0 = Date.now();
    let outcome = await step(id, 'pending', 'down', DOWN, t0, deps);
    assert.equal(outcome.result, 'success');
    assert.equal(rowOf(id).last_notified_status, 'down');
    outcome = await step(id, 'down', 'up', UP, t0 + 30_000, deps);
    assert.equal(outcome.result, 'skipped');
    assert.equal(rowOf(id).last_notified_status, 'down');
    outcome = await step(id, 'up', 'up', UP, t0 + 90_000, deps);
    assert.equal(outcome.result, 'success');
    assert.equal(dispatchCalls.length, 2);
    assert.equal(dispatchCalls[1].eventType, 'service_recovered');
    outcome = await step(id, 'up', 'up', UP, t0 + 95_000, deps);
    assert.equal(outcome.result, 'none');
    assert.equal(dispatchCalls.length, 2);
    outcome = await step(id, 'up', 'down', DOWN, t0 + 96_000, deps);
    assert.equal(outcome.result, 'skipped');
    outcome = await step(id, 'down', 'down', DOWN, t0 + 151_000, deps);
    assert.equal(outcome.result, 'success');
    assert.equal(dispatchCalls.length, 3);
    assert.equal(dispatchCalls[2].eventType, 'service_down');
    // C-07：eventKey 不含时间戳，同一监控/状态的重复发送复用同一行，避免无界增长。
    assert.equal(dispatchCalls[0].eventKey, `service-${id}-down`);
    assert.equal(dispatchCalls[2].eventKey, `service-${id}-down`);
    assert.equal(dispatchCalls[1].eventKey, `service-${id}-up`);
  } finally {
    cleanupWorld();
  }
});

test('通知：pending→up 静默记录、down→down 不重复、编辑/暂停不派发', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const { id } = await setupMonitor(world, 'notify-silent');
    const calls = [];
    const deps = { dispatch: (payload) => (calls.push(payload), { queued: 1 }), skipOutcome: true };
    const outcome = await processStatusNotification({
      monitor: rowOf(id),
      prevStatus: 'pending',
      nextStatus: 'up',
      result: UP,
      nowMs: Date.now(),
      deps,
    });
    assert.equal(outcome.result, 'none');
    assert.equal(rowOf(id).last_notified_status, 'up');
    assert.equal(calls.length, 0);
    store.updateMonitorRow(id, { enabled: 0, status: 'paused' });
    const paused = await processStatusNotification({
      monitor: rowOf(id),
      prevStatus: 'up',
      nextStatus: 'down',
      result: DOWN,
      nowMs: Date.now() + 120_000,
      deps,
    });
    assert.equal(paused.result, 'skipped');
    assert.equal(calls.length, 0);
  } finally {
    cleanupWorld();
  }
});

test('通知：渠道 500 记录失败、不改变监控状态、不无限重试', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  const hook = await setupWebhook({ status: 500 });
  try {
    const { id } = await setupMonitor(world, 'notify-fail');
    const rowBefore = rowOf(id);
    const outcome = await processStatusNotification({
      monitor: rowBefore,
      prevStatus: 'pending',
      nextStatus: 'down',
      result: DOWN,
      nowMs: Date.now(),
    });
    assert.equal(outcome.result, 'success');
    await waitForNotificationsIdle(8000);
    const failed = await waitFor(() => {
      const row = rowOf(id);
      return row.last_notify_result === 'failed' ? row : null;
    });
    assert.ok(failed, '应记录投递失败');
    assert.equal(rowOf(id).status, rowBefore.status, '通知失败不改变监控状态');
    assert.ok(hook.requests.length <= 3, '内部重试有上限，不无限重试');
  } finally {
    setNotificationTimingForTest({ retryDelaysMs: [1000, 4000] });
    await hook.server.close();
    cleanupWorld();
  }
});
