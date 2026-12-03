import {
  cleanupWorld,
  createHandlerWorld,
  createScopedStore,
  isOwnName,
  resetSchedulerForTest,
  runDueMonitors,
  store,
  uniqueName,
} from './helpers/monitor-services-world.js';
import assert from 'node:assert/strict';
import test from 'node:test';

function scopedDeps() {
  return { store: createScopedStore(), notify: async () => ({ result: 'none', detail: '' }) };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function createMonitor(world, label, overrides = {}) {
  const response = await world.call('handleCreateMonitor', {
    body: {
      name: uniqueName(label),
      type: 'http',
      target: `http://10.9.8.7:8123/${label}`,
      ...overrides,
    },
  });
  assert.equal(response.status, 201);
  return response.json().monitor.id;
}

test('调度：到期选择、暂停不调度、未到期跳过', async () => {
  resetSchedulerForTest();
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const dueId = await createMonitor(world, 'due');
    const recentId = await createMonitor(world, 'recent');
    const pausedId = await createMonitor(world, 'paused');
    await world.call('handlePauseMonitor', { params: [String(pausedId)] });
    const now = Date.now();
    store.updateMonitorRow(recentId, { last_checked_at: new Date(now).toISOString() });
    resetSchedulerForTest();
    const calls = [];
    const deps = {
      ...scopedDeps(),
      now: () => now,
      probes: {
        http: async (target) => {
          calls.push(target);
          return { ok: true, responseMs: 1, errorType: '', httpStatus: 200 };
        },
      },
    };
    const run = await runDueMonitors({ now, deps });
    await Promise.all(run.tasks);
    assert.equal(run.started, 1, '只调度 due；recent 未到期、paused 不调度');
    assert.equal(calls.length, 1);
    assert.equal(store.getMonitorRow(dueId).status, 'up');
    assert.equal(store.getMonitorRow(pausedId).status, 'paused');
    assert.equal(store.listRecentHeartbeats(recentId).length, 0);
  } finally {
    resetSchedulerForTest();
    cleanupWorld();
  }
});

test('调度：全局并发 ≤10、每项单在途、超限跳过不记心跳', async () => {
  resetSchedulerForTest();
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    for (let index = 0; index < 12; index += 1) {
      await createMonitor(world, `concurrent-${index}`);
    }
    const gate = deferred();
    let running = 0;
    const deps = {
      ...scopedDeps(),
      probes: {
        http: async () => {
          running += 1;
          await gate.promise;
          return { ok: true, responseMs: 1, errorType: '', httpStatus: 200 };
        },
      },
    };
    const first = await runDueMonitors({ now: Date.now(), deps });
    assert.equal(first.started, 10);
    const second = await runDueMonitors({ now: Date.now(), deps });
    assert.equal(second.started, 0, '同一项不得并发第二周期');
    assert.equal(running, 10);
    gate.resolve();
    await Promise.all(first.tasks);
    const third = await runDueMonitors({ now: Date.now(), deps });
    assert.equal(third.started, 2);
    gate.resolve();
    await Promise.all(third.tasks);
    assert.equal(
      store.listMonitorRows().filter((row) => isOwnName(row.name) && row.status === 'up').length,
      12,
    );
  } finally {
    resetSchedulerForTest();
    cleanupWorld();
  }
});

test('调度：重试一个周期只写一条心跳，异常被捕获', async () => {
  resetSchedulerForTest();
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const retryId = await createMonitor(world, 'retry', { retries: 2 });
    const throwId = await createMonitor(world, 'throw');
    let retryCalls = 0;
    const deps = {
      ...scopedDeps(),
      probes: {
        http: async (target) => {
          if (target.includes('throw')) throw new Error('boom');
          retryCalls += 1;
          return retryCalls < 3
            ? { ok: false, errorType: 'refused', responseMs: null, httpStatus: 0 }
            : { ok: true, responseMs: 6, errorType: '', httpStatus: 200 };
        },
      },
    };
    const run = await runDueMonitors({ now: Date.now(), deps });
    await Promise.all(run.tasks);
    const retryBeats = store.listRecentHeartbeats(retryId);
    assert.equal(retryBeats.length, 1);
    assert.equal(retryBeats[0].attempts, 3);
    assert.equal(store.getMonitorRow(retryId).status, 'up');
    const thrown = store.getMonitorRow(throwId);
    assert.equal(thrown.status, 'down');
    assert.equal(thrown.last_error_type, 'unknown');
  } finally {
    resetSchedulerForTest();
    cleanupWorld();
  }
});

test('调度：暂停/删除/改目标后的在途结果丢弃', async () => {
  resetSchedulerForTest();
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const pausedId = await createMonitor(world, 'in-flight-pause', { retries: 0 });
    const deletedId = await createMonitor(world, 'in-flight-delete', { retries: 0 });
    const changedId = await createMonitor(world, 'in-flight-change', { retries: 0 });
    const gates = new Map();
    const deps = {
      ...scopedDeps(),
      probes: {
        http: async (target) => {
          const key = ['in-flight-pause', 'in-flight-delete', 'in-flight-change'].find((label) =>
            target.includes(label),
          );
          const gate = deferred();
          gates.set(key, gate);
          await gate.promise;
          return { ok: false, errorType: 'timeout', responseMs: null, httpStatus: 0 };
        },
      },
    };
    const run = await runDueMonitors({ now: Date.now(), deps });
    assert.equal(run.started, 3);
    await world.call('handlePauseMonitor', { params: [String(pausedId)] });
    const deleted = store.getMonitorRow(deletedId);
    await world.call('handleDeleteMonitor', {
      params: [String(deletedId)],
      body: { confirmName: deleted.name },
    });
    await world.call('handleUpdateMonitor', {
      params: [String(changedId)],
      body: { target: 'http://10.9.8.8:9/new', confirmTargetChange: true },
    });
    for (const gate of gates.values()) gate.resolve();
    await Promise.all(run.tasks);
    assert.equal(store.listRecentHeartbeats(pausedId).length, 0);
    assert.equal(store.getMonitorRow(pausedId).status, 'paused');
    assert.equal(store.getMonitorRow(deletedId), null);
    assert.equal(store.listRecentHeartbeats(changedId).length, 0);
    assert.equal(store.getMonitorRow(changedId).status, 'pending');
  } finally {
    resetSchedulerForTest();
    cleanupWorld();
  }
});
