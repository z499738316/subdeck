import {
  cleanupWorld,
  createHandlerWorld,
  db,
  DB_PATH,
  isOwnName,
  setPingCapabilityForTest,
  store,
  uniqueName,
} from './helpers/monitor-services-world.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

function fields(name, overrides = {}) {
  return { name, type: 'http', target: 'http://10.9.8.7:8123/health', ...overrides };
}

async function createProbedMonitor(world, label) {
  const name = uniqueName(label);
  const created = await world.call('handleCreateMonitor', {
    body: fields(name, { notifyEnabled: true }),
  });
  assert.equal(created.status, 201);
  const id = created.json().monitor.id;
  const seed = store.getMonitorRow(id);
  store.applyProbeResult({
    monitorId: id,
    targetVersion: seed.target_version,
    status: 'up',
    checkedAt: new Date().toISOString(),
    responseMs: 5,
    attempts: 1,
    errorType: '',
    httpStatus: 200,
    certExpiresAt: null,
    redirects: 0,
  });
  const rowBefore = store.getMonitorRow(id);
  assert.equal(rowBefore.status, 'up');
  return { id, name, rowBefore };
}

test('API：创建 HTTP/TCP/Ping 与列表摘要/审计', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    setPingCapabilityForTest({ supported: true });
    const http = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('api-http'), {
        target: 'http://10.9.8.7:8123/path/to?q=secret-query',
        group: '核心',
        intervalSeconds: 120,
        timeoutSeconds: 5,
        retries: 1,
        method: 'HEAD',
        expectedStatus: 204,
      }),
    });
    assert.equal(http.status, 201);
    const tcp = await world.call('handleCreateMonitor', {
      body: { name: uniqueName('api-tcp'), type: 'tcp', target: '10.9.8.7:3306', group: '' },
    });
    assert.equal(tcp.status, 201);
    const ping = await world.call('handleCreateMonitor', {
      body: { name: uniqueName('api-ping'), type: 'ping', target: '10.9.8.7' },
    });
    assert.equal(ping.status, 201);
    const list = await world.call('handleListMonitors', { method: 'GET' });
    assert.equal(list.status, 200);
    const body = list.json();
    const own = body.monitors.filter((item) => isOwnName(item.name));
    assert.equal(own.length, 3);
    const httpItem = own.find((item) => item.type === 'http');
    assert.equal(httpItem.targetSummary, 'http://10.9.8.7:8123');
    assert.ok(!httpItem.targetSummary.includes('path'));
    assert.equal(httpItem.status, 'pending');
    assert.equal(httpItem.group, '核心');
    assert.equal(httpItem.method, 'HEAD');
    assert.equal(httpItem.expectedStatus, 204);
    assert.ok(body.summary.pending >= 3);
    assert.ok(['normal', 'abnormal', 'checking', 'none'].includes(body.summary.overall));
    assert.equal(typeof body.pingSupported, 'boolean');
    assert.ok(body.statusPage);
    assert.ok(world.audits.some((entry) => entry.action === 'monitor.create'));
    assert.ok(!JSON.stringify(world.audits).includes('10.9.8.7'));
  } finally {
    cleanupWorld();
  }
});

test('API：创建尊重 notifyEnabled，缺省 false，仅布尔 true 开启；PUT 保持/更新', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const omitted = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('notify-default')),
    });
    assert.equal(omitted.status, 201);
    assert.equal(omitted.json().monitor.notifyEnabled, false);
    assert.equal(store.getMonitorRow(omitted.json().monitor.id).notify_enabled, 0);

    const truthy = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('notify-truthy'), { notifyEnabled: 1 }),
    });
    assert.equal(truthy.status, 201);
    assert.equal(truthy.json().monitor.notifyEnabled, false, '非布尔 true 按关闭处理');

    const enabled = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('notify-true'), { notifyEnabled: true }),
    });
    assert.equal(enabled.status, 201);
    assert.equal(enabled.json().monitor.notifyEnabled, true);
    const id = enabled.json().monitor.id;

    const off = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('notify-false'), { notifyEnabled: false }),
    });
    assert.equal(off.status, 201);
    assert.equal(off.json().monitor.notifyEnabled, false);

    const updated = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { notifyEnabled: false },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json().monitor.notifyEnabled, false);
    const keep = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { group: '' },
    });
    assert.equal(keep.status, 200);
    assert.equal(keep.json().monitor.notifyEnabled, false, '不传时保持原值');

    const detail = await world.call('handleMonitorDetail', {
      params: [String(id)],
      method: 'GET',
    });
    assert.equal(detail.status, 200);
    assert.equal(detail.json().monitor.notifyEnabled, false);
    const list = await world.call('handleListMonitors', { method: 'GET' });
    const own = list.json().monitors.filter((item) => isOwnName(item.name));
    assert.equal(own.filter((item) => item.notifyEnabled).length, 0);
  } finally {
    cleanupWorld();
  }
});

test('API：PUT notifyEnabled 严格布尔：true/false 生效，不传保持', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const created = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('notify-put'), { notifyEnabled: true }),
    });
    assert.equal(created.status, 201);
    const id = created.json().monitor.id;
    assert.equal(store.getMonitorRow(id).notify_enabled, 1);

    const off = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { notifyEnabled: false },
    });
    assert.equal(off.status, 200);
    assert.equal(off.json().monitor.notifyEnabled, false);
    assert.equal(store.getMonitorRow(id).notify_enabled, 0);

    const on = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { notifyEnabled: true },
    });
    assert.equal(on.status, 200);
    assert.equal(on.json().monitor.notifyEnabled, true);
    assert.equal(store.getMonitorRow(id).notify_enabled, 1);

    const keepOn = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { group: '保留' },
    });
    assert.equal(keepOn.status, 200);
    assert.equal(keepOn.json().monitor.notifyEnabled, true, '不传保持 true');

    await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { notifyEnabled: false },
    });
    const keepOff = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { group: '' },
    });
    assert.equal(keepOff.status, 200);
    assert.equal(keepOff.json().monitor.notifyEnabled, false, '不传保持 false');
  } finally {
    cleanupWorld();
  }
});

test('API：PUT notifyEnabled 非布尔 400 且不部分写入、不写审计', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const originalName = uniqueName('notify-invalid');
    const created = await world.call('handleCreateMonitor', {
      body: fields(originalName, { notifyEnabled: true }),
    });
    assert.equal(created.status, 201);
    const id = created.json().monitor.id;
    const updates = () => world.audits.filter((entry) => entry.action === 'monitor.update').length;
    const auditBefore = updates();

    for (const value of ['false', 'true', 1, 0, null, [], {}]) {
      const response = await world.call('handleUpdateMonitor', {
        params: [String(id)],
        body: { notifyEnabled: value },
      });
      assert.equal(response.status, 400, `非布尔应 400：${JSON.stringify(value)}`);
      assert.match(response.json().error.message, /notifyEnabled/, JSON.stringify(value));
      const row = store.getMonitorRow(id);
      assert.equal(row.notify_enabled, 1, `非法值不应写库：${JSON.stringify(value)}`);
      assert.equal(row.name, originalName);
    }

    const mixed = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { name: uniqueName('notify-mixed'), notifyEnabled: 'false' },
    });
    assert.equal(mixed.status, 400);
    const row = store.getMonitorRow(id);
    assert.equal(row.name, originalName, '名称未被部分写入');
    assert.equal(row.notify_enabled, 1);
    assert.equal(updates(), auditBefore, '400 不写成功更新审计');
  } finally {
    cleanupWorld();
  }
});

test('API：POST enabled 严格布尔：缺省启用，true/false 落库，非布尔 400 不建行不写审计', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const ownCount = () => store.listMonitorRows().filter((row) => isOwnName(row.name)).length;
    const createdAudits = () =>
      world.audits.filter((entry) => entry.action === 'monitor.create').length;
    const before = ownCount();
    const auditBefore = createdAudits();

    for (const value of ['false', 'true', 1, 0, null, [], {}, '']) {
      const label = JSON.stringify(value);
      const response = await world.call('handleCreateMonitor', {
        body: fields(uniqueName('enabled-bad'), { enabled: value }),
      });
      assert.equal(response.status, 400, `非布尔 enabled 应 400：${label}`);
      assert.match(response.json().error.message, /enabled/, label);
      assert.equal(ownCount(), before, `400 不得创建行：${label}`);
      assert.equal(createdAudits(), auditBefore, `400 不得写创建审计：${label}`);
    }

    const mixed = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('enabled-mixed'), { enabled: 'false', notifyEnabled: true }),
    });
    assert.equal(mixed.status, 400, '混合非法请求整体 400');
    assert.equal(ownCount(), before, '混合请求不得部分创建');
    assert.equal(createdAudits(), auditBefore);

    const omitted = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('enabled-default')),
    });
    assert.equal(omitted.status, 201);
    assert.equal(omitted.json().monitor.enabled, true, '缺省仍按启用');
    assert.equal(store.getMonitorRow(omitted.json().monitor.id).enabled, 1);

    const off = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('enabled-false'), { enabled: false, notifyEnabled: 'true' }),
    });
    assert.equal(off.status, 201);
    assert.equal(off.json().monitor.enabled, false);
    const offRow = store.getMonitorRow(off.json().monitor.id);
    assert.equal(offRow.enabled, 0);
    assert.equal(offRow.status, 'paused');
    assert.equal(offRow.notify_enabled, 0, 'notifyEnabled 语义不变：非布尔按关闭');

    const on = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('enabled-true'), { enabled: true }),
    });
    assert.equal(on.status, 201);
    assert.equal(on.json().monitor.enabled, true);
    assert.equal(store.getMonitorRow(on.json().monitor.id).enabled, 1);
  } finally {
    cleanupWorld();
  }
});

test('API：PUT enabled 非布尔 400：不落库、不写成功审计、不部分写入', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const { id, name, rowBefore } = await createProbedMonitor(world, 'enabled-put');
    const updates = () => world.audits.filter((entry) => entry.action === 'monitor.update').length;
    const auditBefore = updates();

    for (const value of ['false', 'true', 1, 0, null, [], {}, '']) {
      const label = JSON.stringify(value);
      const response = await world.call('handleUpdateMonitor', {
        params: [String(id)],
        body: { enabled: value },
      });
      assert.equal(response.status, 400, `非布尔 enabled 应 400：${label}`);
      assert.match(response.json().error.message, /enabled/, label);
      const row = store.getMonitorRow(id);
      assert.equal(row.enabled, rowBefore.enabled, `非法值不应写库：${label}`);
      assert.equal(row.status, rowBefore.status, `非法值不应改状态：${label}`);
      assert.equal(row.last_checked_at, rowBefore.last_checked_at);
      assert.equal(row.notify_enabled, rowBefore.notify_enabled);
      assert.equal(row.name, name);
      assert.equal(updates(), auditBefore, `400 不写成功更新审计：${label}`);
    }

    const mixed = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { name: uniqueName('enabled-mixed'), enabled: 'false' },
    });
    assert.equal(mixed.status, 400);
    assert.equal(store.getMonitorRow(id).name, name, '名称未被部分写入');
    assert.equal(store.getMonitorRow(id).enabled, rowBefore.enabled);
    assert.equal(updates(), auditBefore);

    for (const value of ['false', 'true', 0, 1, null, [], {}]) {
      const response = await world.call('handleUpdateMonitor', {
        params: [String(id)],
        body: { notifyEnabled: value },
      });
      assert.equal(response.status, 400, `notifyEnabled 非布尔仍 400：${JSON.stringify(value)}`);
    }
    assert.equal(store.getMonitorRow(id).notify_enabled, rowBefore.notify_enabled);
    assert.equal(updates(), auditBefore, 'notifyEnabled 400 不写成功审计');
  } finally {
    cleanupWorld();
  }
});

test('API：PUT enabled 布尔生效与缺省保持：启停状态按既有语义转换', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const { id, name, rowBefore } = await createProbedMonitor(world, 'enabled-put');
    const unchanged = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { enabled: true },
    });
    assert.equal(unchanged.status, 200);
    const rowAfterUnchanged = store.getMonitorRow(id);
    assert.equal(rowAfterUnchanged.enabled, 1);
    assert.equal(rowAfterUnchanged.status, 'up', '值未变化时不重复写启停状态');
    assert.equal(rowAfterUnchanged.last_checked_at, rowBefore.last_checked_at);

    const paused = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { enabled: false },
    });
    assert.equal(paused.status, 200);
    assert.equal(paused.json().monitor.enabled, false);
    const pausedRow = store.getMonitorRow(id);
    assert.equal(pausedRow.enabled, 0);
    assert.equal(pausedRow.status, 'paused', '启用→禁用按暂停语义');

    const keepOff = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { group: '保留' },
    });
    assert.equal(keepOff.status, 200);
    assert.equal(keepOff.json().monitor.enabled, false, '不传保持 false');

    const resumed = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { enabled: true },
    });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.json().monitor.enabled, true);
    const resumedRow = store.getMonitorRow(id);
    assert.equal(resumedRow.enabled, 1);
    assert.equal(resumedRow.status, 'pending', '禁用→启用按恢复语义');
    assert.equal(resumedRow.last_checked_at, null);

    const keepOn = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { group: '' },
    });
    assert.equal(keepOn.status, 200);
    assert.equal(keepOn.json().monitor.enabled, true, '不传保持 true');
    assert.equal(store.getMonitorRow(id).name, name);
  } finally {
    cleanupWorld();
  }
});

test('DB：notify_enabled 列默认 1 接受不迁移；插入路径显式写 0/1', () => {
  cleanupWorld();
  const nowIso = new Date().toISOString();
  const rowInput = (name, notifyEnabled) => ({
    name,
    nameKey: name.toLowerCase(),
    type: 'http',
    group: '',
    targetCipher: 'x',
    targetSummaryCipher: 'x',
    method: 'GET',
    expectedStatus: 200,
    intervalSeconds: 60,
    timeoutSeconds: 10,
    retries: 0,
    notifyEnabled,
    enabled: 1,
    status: 'pending',
    targetVersion: 1,
    nowIso,
  });
  try {
    const trueId = store.insertMonitorRow(rowInput(uniqueName('schema-true'), true));
    assert.equal(store.getMonitorRow(trueId).notify_enabled, 1);
    const falseId = store.insertMonitorRow(rowInput(uniqueName('schema-false'), false));
    assert.equal(store.getMonitorRow(falseId).notify_enabled, 0);
    // 调用方漏传时不依赖列默认 1：插入路径显式写 0。
    const omittedId = store.insertMonitorRow(rowInput(uniqueName('schema-omit'), undefined));
    assert.equal(store.getMonitorRow(omittedId).notify_enabled, 0);

    // 绕过插入路径直接 INSERT 且省略该列才会得到列默认 1；当前无其他运行时插入路径，接受。
    const rawName = uniqueName('schema-raw');
    db.prepare(
      `INSERT INTO service_monitors
         (name, name_key, type, target_cipher, target_summary_cipher, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(rawName, rawName.toLowerCase(), 'http', 'x', 'x', nowIso, nowIso);
    assert.equal(store.findMonitorByNameKey(rawName.toLowerCase()).notify_enabled, 1);

    const column = db
      .prepare('PRAGMA table_info(service_monitors)')
      .all()
      .find((item) => item.name === 'notify_enabled');
    assert.equal(column.type, 'INTEGER');
    assert.equal(column.notnull, 1);
    assert.equal(column.dflt_value, '1');
  } finally {
    cleanupWorld();
  }
});

test('API：字段校验与受禁目标 400', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const name = uniqueName('api-valid');
    assert.equal((await world.call('handleCreateMonitor', { body: fields(name) })).status, 201);
    const duplicate = await world.call('handleCreateMonitor', {
      body: fields(name.toUpperCase()),
    });
    assert.equal(duplicate.status, 409);
    const invalid = [
      [fields(''), 400],
      [fields('x'.repeat(33)), 400],
      [fields(uniqueName('g'), { group: 'x'.repeat(21) }), 400],
      [fields(uniqueName('i'), { intervalSeconds: 90 }), 400],
      [fields(uniqueName('t'), { timeoutSeconds: 0 }), 400],
      [fields(uniqueName('t2'), { timeoutSeconds: 61 }), 400],
      [fields(uniqueName('r'), { retries: 6 }), 400],
      [fields(uniqueName('e'), { expectedStatus: 99 }), 400],
      [fields(uniqueName('m'), { method: 'POST' }), 400],
      [fields(uniqueName('u'), { target: 'http://user:pass@10.0.0.1/' }), 400],
      [fields(uniqueName('f'), { target: 'http://10.0.0.1/#x' }), 400],
      [fields(uniqueName('l'), { target: 'http://127.0.0.1/' }), 400],
      [fields(uniqueName('m2'), { target: 'http://169.254.169.254/' }), 400],
      [fields(uniqueName('m3'), { target: 'http://metadata.google.internal./' }), 400],
      [{ name: uniqueName('tcp'), type: 'tcp', target: 'host/path:80' }, 400],
      [{ name: uniqueName('tcp2'), type: 'tcp', target: '10.0.0.1:0' }, 400],
      [{ name: uniqueName('ping'), type: 'ping', target: '-10.0.0.1' }, 400],
      [{ name: uniqueName('type'), type: 'dns', target: '10.0.0.1' }, 400],
    ];
    for (const [body, status] of invalid) {
      const response = await world.call('handleCreateMonitor', { body });
      assert.equal(response.status, status, `${JSON.stringify(body.name)} 应 ${status}`);
    }
    assert.equal(store.listMonitorRows().filter((row) => isOwnName(row.name)).length, 1);
  } finally {
    cleanupWorld();
  }
});

function buildLimitScript() {
  const storeUrl = pathToFileURL(
    path.join(process.cwd(), 'src/modules/monitor-services/store.js'),
  ).href;
  const handlersUrl = pathToFileURL(
    path.join(process.cwd(), 'src/modules/monitor-services/handlers.js'),
  ).href;
  const cryptoUrl = pathToFileURL(path.join(process.cwd(), 'src/infra/crypto.js')).href;
  return `
    import { Readable } from 'node:stream';
    import * as store from ${JSON.stringify(storeUrl)};
    import { createMonitorHandlers } from ${JSON.stringify(handlersUrl)};
    import { encryptSecret } from ${JSON.stringify(cryptoUrl)};
    encryptSecret('seed-key');
    for (let i = 0; i < 50; i += 1) {
      store.insertMonitorRow({
        name: 'R2-T-MON-limit-' + i, nameKey: 'r2-t-mon-limit-' + i, type: 'http', group: '',
        targetCipher: 'x', targetSummaryCipher: 'x', method: 'GET', expectedStatus: 200,
        intervalSeconds: 60, timeoutSeconds: 10, retries: 0, notifyEnabled: 1, enabled: 1,
        status: 'pending', targetVersion: 1, nowIso: new Date().toISOString(),
      });
    }
    async function readJson(req) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString();
      return text ? JSON.parse(text) : {};
    }
    const handlers = createMonitorHandlers({
      sendJson: (res, status, data) => { res.out = { status, data }; },
      readJson,
      audit: () => {},
    });
    const req = Readable.from([Buffer.from(JSON.stringify({
      name: 'R2-T-MON-overflow', type: 'http', target: 'http://10.0.0.1/',
    }))]);
    const res = {};
    try {
      await handlers.handleCreateMonitor(req, res, { params: [] });
      res.out = { status: 200, data: res.out?.data };
    } catch (err) {
      res.out = { status: err.status, message: err.message };
    }
    console.log(JSON.stringify(res.out));
  `;
}

test('API：50 项上限（独立 DATA_DIR，避免并行测试共享计数）', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-MON-limit-'));
  const script = buildLimitScript();
  try {
    const output = execFileSync(
      process.execPath,
      ['--no-warnings', '--input-type=module', '-e', script],
      {
        env: { ...process.env, DATA_DIR: dataDir },
        encoding: 'utf8',
        timeout: 30_000,
      },
    ).trim();
    const result = JSON.parse(output);
    assert.equal(result.status, 400);
    assert.match(result.message, /最多/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('API：暂停/恢复保留历史，恢复后待检测并 poke', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const created = await world.call('handleCreateMonitor', { body: fields(uniqueName('pause')) });
    const id = created.json().monitor.id;
    const row = store.getMonitorRow(id);
    store.applyProbeResult({
      monitorId: id,
      targetVersion: row.target_version,
      status: 'up',
      checkedAt: new Date().toISOString(),
      responseMs: 9,
      attempts: 1,
      errorType: '',
      httpStatus: 200,
      certExpiresAt: null,
      redirects: 0,
    });
    const paused = await world.call('handlePauseMonitor', { params: [String(id)], method: 'POST' });
    assert.equal(paused.status, 200);
    assert.equal(store.getMonitorRow(id).status, 'paused');
    assert.equal(store.listRecentHeartbeats(id).length, 1);
    const resumed = await world.call('handleResumeMonitor', { params: [String(id)] });
    assert.equal(resumed.status, 200);
    const rowAfter = store.getMonitorRow(id);
    assert.equal(rowAfter.status, 'pending');
    assert.equal(rowAfter.enabled, 1);
    assert.equal(rowAfter.last_checked_at, null);
    assert.equal(store.listRecentHeartbeats(id).length, 1);
    assert.ok(world.audits.some((entry) => entry.action === 'monitor.pause'));
    assert.ok(world.audits.some((entry) => entry.action === 'monitor.resume'));
  } finally {
    cleanupWorld();
  }
});

test('API：修改非目标字段保留历史；改类型/目标需确认并清空心跳', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const created = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('update'), { target: 'http://10.9.8.7:8123/old' }),
    });
    const id = created.json().monitor.id;
    const row = store.getMonitorRow(id);
    store.applyProbeResult({
      monitorId: id,
      targetVersion: row.target_version,
      status: 'up',
      checkedAt: new Date().toISOString(),
      responseMs: 4,
      attempts: 1,
      errorType: '',
      httpStatus: 200,
      certExpiresAt: null,
      redirects: 0,
    });
    const renamed = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { name: uniqueName('update-new'), intervalSeconds: 300, notifyEnabled: false },
    });
    assert.equal(renamed.status, 200);
    assert.equal(store.listRecentHeartbeats(id).length, 1);
    assert.equal(store.getMonitorRow(id).interval_seconds, 300);
    const conflict = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { target: 'http://10.9.8.7:8123/new' },
    });
    assert.equal(conflict.status, 409);
    const changed = await world.call('handleUpdateMonitor', {
      params: [String(id)],
      body: { target: 'http://10.9.8.8:9000/new?x=1', confirmTargetChange: true },
    });
    assert.equal(changed.status, 200);
    const after = store.getMonitorRow(id);
    assert.equal(after.status, 'pending');
    assert.equal(after.target_version, row.target_version + 1);
    assert.equal(store.listRecentHeartbeats(id).length, 0);
    assert.ok(!JSON.stringify(world.audits).includes('10.9.8.8'));
    const detail = await world.call('handleMonitorDetail', {
      params: [String(id)],
      method: 'GET',
    });
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.json().chart, []);
    assert.equal(detail.json().lastNotification.result, 'none');
  } finally {
    cleanupWorld();
  }
});

test('API：删除需名称完全一致并级联删除心跳；目标不出现在 DB 明文中', async () => {
  cleanupWorld();
  const world = createHandlerWorld();
  try {
    const marker = `plain-${Math.random().toString(36).slice(2, 10)}`;
    const created = await world.call('handleCreateMonitor', {
      body: fields(uniqueName('delete'), {
        target: `http://10.9.8.7:8123/${marker}?q=${marker}`,
      }),
    });
    const id = created.json().monitor.id;
    const row = store.getMonitorRow(id);
    store.applyProbeResult({
      monitorId: id,
      targetVersion: row.target_version,
      status: 'down',
      checkedAt: new Date().toISOString(),
      responseMs: null,
      attempts: 1,
      errorType: 'refused',
      httpStatus: 0,
      certExpiresAt: null,
      redirects: 0,
    });
    assert.equal(store.listRecentHeartbeats(id).length, 1);
    const view = await world.call('handleViewMonitorTarget', { params: [String(id)] });
    assert.equal(view.status, 200);
    assert.match(view.json().target, new RegExp(marker));
    assert.ok(world.audits.some((entry) => entry.action === 'monitor.target.view'));
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const raw = fs.readFileSync(DB_PATH);
    assert.equal(raw.includes(marker), false, 'DB 不应出现目标明文');
    assert.equal(raw.includes('10.9.8.7'), false, 'DB 不应出现目标 host 明文');
    const wrong = await world.call('handleDeleteMonitor', {
      params: [String(id)],
      body: { confirmName: 'wrong' },
    });
    assert.equal(wrong.status, 400);
    const deleted = await world.call('handleDeleteMonitor', {
      params: [String(id)],
      body: { confirmName: created.json().monitor.name },
    });
    assert.equal(deleted.status, 200);
    assert.equal(store.getMonitorRow(id), null);
    assert.equal(store.listRecentHeartbeats(id).length, 0);
    assert.ok(world.audits.some((entry) => entry.action === 'monitor.delete'));
  } finally {
    cleanupWorld();
  }
});
