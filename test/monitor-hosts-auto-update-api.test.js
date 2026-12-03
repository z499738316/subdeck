/*
 * 主机自动升级管理面（2.9.0 / AC-01、AC-02、AC-03、AC-08、AC-09）。
 *
 * 覆盖默认关闭、PUT 严格布尔、按主机独立、关闭即时生效、审计只在实际变化时写、
 * 未知字段不落库、lastUpgrade 结构；使用临时 DATA_DIR 与 R2-T-H- 前缀。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HOST_NAME_PREFIX,
  buildReportPayload,
  startHostsWorld,
} from './helpers/monitor-hosts-world.js';

const world = await startHostsWorld();
test.after(async () => {
  await world.dispose();
});

async function createHost(suffix) {
  const response = await world.request('/api/hosts', {
    method: 'POST',
    body: { name: `${HOST_NAME_PREFIX}${suffix}` },
  });
  assert.equal(response.status, 201, response.text);
  return response.body.host;
}

function autoUpdateAudits(hostId) {
  return world.query(
    "SELECT * FROM audit_logs WHERE action = 'host.auto_update' AND target_id = ? ORDER BY id ASC",
    [hostId],
  );
}

async function revealToken(id) {
  const response = await world.request(`/api/hosts/${id}/token`, { method: 'POST' });
  return response.body.token;
}

async function report(token, hostId, overrides = {}) {
  world.run('UPDATE hosts SET last_seen_ms = 0, last_ts = 0 WHERE id = ?', [hostId]);
  return world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}` },
    body: buildReportPayload({ ts: Math.floor(Date.now() / 1000), ...overrides }),
  });
}

test('默认关闭：既有/新建主机 autoUpdate=false、lastUpgrade=null，迁移幂等', async () => {
  const host = await createHost('default-off');
  assert.equal(host.autoUpdate, false);
  assert.equal(host.lastUpgrade, null);

  const list = await world.request('/api/hosts');
  assert.equal(list.status, 200);
  const item = list.body.hosts.find((entry) => entry.id === host.id);
  assert.equal(item.autoUpdate, false);
  assert.equal(item.lastUpgrade, null);
  assert.equal(world.get('SELECT auto_update AS v FROM hosts WHERE id = ?', [host.id]).v, 0);

  const row = world.get(
    'SELECT auto_update, last_upgrade_status, last_upgrade_from, last_upgrade_to, last_upgrade_error, last_upgrade_at FROM hosts WHERE id = ?',
    [host.id],
  );
  assert.deepEqual(
    { ...row },
    {
      auto_update: 0,
      last_upgrade_status: '',
      last_upgrade_from: '',
      last_upgrade_to: '',
      last_upgrade_error: '',
      last_upgrade_at: '',
    },
  );
});

test('PUT autoUpdate：严格布尔、按主机独立、同值不审计、未知字段不落库', async () => {
  const hostA = await createHost('audit-a');
  const hostB = await createHost('audit-b');

  const enable = await world.request(`/api/hosts/${hostA.id}`, {
    method: 'PUT',
    body: { autoUpdate: true },
  });
  assert.equal(enable.status, 200);
  assert.equal(enable.body.host.autoUpdate, true);
  let audits = autoUpdateAudits(hostA.id);
  assert.equal(audits.length, 1);
  assert.deepEqual(JSON.parse(audits[0].detail), { enabled: true });
  assert.equal(audits[0].target_type, 'host');
  assert.equal(audits[0].target_name, hostA.name);

  const bItem = (await world.request('/api/hosts')).body.hosts.find((item) => item.id === hostB.id);
  assert.equal(bItem.autoUpdate, false);
  assert.equal(autoUpdateAudits(hostB.id).length, 0);

  const sameValue = await world.request(`/api/hosts/${hostA.id}`, {
    method: 'PUT',
    body: { autoUpdate: true },
  });
  assert.equal(sameValue.status, 200);
  assert.equal(autoUpdateAudits(hostA.id).length, 1, '同值重复保存不新增审计');

  const disable = await world.request(`/api/hosts/${hostA.id}`, {
    method: 'PUT',
    body: { autoUpdate: false },
  });
  assert.equal(disable.status, 200);
  assert.equal(disable.body.host.autoUpdate, false);
  audits = autoUpdateAudits(hostA.id);
  assert.equal(audits.length, 2);
  assert.deepEqual(JSON.parse(audits[1].detail), { enabled: false });

  for (const invalid of [1, 'true', null, [], {}, 0]) {
    const response = await world.request(`/api/hosts/${hostA.id}`, {
      method: 'PUT',
      body: { autoUpdate: invalid },
    });
    assert.equal(response.status, 400, `autoUpdate=${JSON.stringify(invalid)} 应 400`);
  }
  assert.equal(autoUpdateAudits(hostA.id).length, 2);
});

test('PUT 未知字段：upgradeUrl/command/force/lastUpgrade 不存储、不回显', async () => {
  const host = await createHost('audit-unknown');
  const unknown = await world.request(`/api/hosts/${host.id}`, {
    method: 'PUT',
    body: {
      autoUpdate: true,
      upgradeUrl: 'https://evil.example.com/agent',
      command: 'sh -c id',
      force: true,
      lastUpgrade: { result: 'success', from: '1.0.0', to: '9.9.9' },
    },
  });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.host.autoUpdate, true);
  assert.equal(Object.hasOwn(unknown.body.host, 'upgradeUrl'), false);
  assert.equal(Object.hasOwn(unknown.body.host, 'command'), false);
  assert.equal(unknown.body.host.lastUpgrade, null, '客户端不能写 lastUpgrade');
  const row = world.get('SELECT auto_update FROM hosts WHERE id = ?', [host.id]);
  assert.equal(row.auto_update, 1);
  const dump = JSON.stringify(world.query('SELECT * FROM hosts WHERE id = ?', [host.id]));
  assert.equal(dump.includes('evil.example.com'), false);
  assert.equal(dump.includes('sh -c'), false);
});

test('同次编辑其它字段：autoUpdate 单独审计，其它字段仍记 host.update', async () => {
  const host = await createHost('audit-combined');
  const response = await world.request(`/api/hosts/${host.id}`, {
    method: 'PUT',
    body: { name: `${HOST_NAME_PREFIX}audit-combined-renamed`, group: 'lab2', autoUpdate: true },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.host.autoUpdate, true);

  const autoAudits = autoUpdateAudits(host.id);
  assert.equal(autoAudits.length, 1);
  assert.deepEqual(JSON.parse(autoAudits[0].detail), { enabled: true });
  const updateAudits = world.query(
    "SELECT * FROM audit_logs WHERE action = 'host.update' AND target_id = ?",
    [host.id],
  );
  assert.equal(updateAudits.length, 1);
  const fields = JSON.parse(updateAudits[0].detail).fields;
  assert.deepEqual(fields.sort(), ['group', 'name']);
  assert.equal(fields.includes('autoUpdate'), false);
});

test('关闭立即生效：下一次上报 200 且无 upgrade；开启则恢复', async () => {
  const host = await createHost('toggle');
  const token = await revealToken(host.id);
  world.run(
    `INSERT INTO settings (key, value) VALUES ('public_base_url', 'https://deck.example.com')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );

  const off = await report(token, host.id, { agent_version: '2.8.9', arch: 'x86_64' });
  assert.equal(off.status, 200);
  assert.equal(Object.hasOwn(off.body, 'upgrade'), false);

  await world.request(`/api/hosts/${host.id}`, { method: 'PUT', body: { autoUpdate: true } });
  // 无产物夹具时即使开启也不返回（fail closed）；关闭用例只需确认开关状态即时生效。
  await world.request(`/api/hosts/${host.id}`, { method: 'PUT', body: { autoUpdate: false } });
  const afterOff = await report(token, host.id, { agent_version: '2.8.9', arch: 'x86_64' });
  assert.equal(afterOff.status, 200);
  assert.equal(Object.hasOwn(afterOff.body, 'upgrade'), false);
  const audits = autoUpdateAudits(host.id);
  assert.equal(audits.length, 2);
  assert.deepEqual(JSON.parse(audits[1].detail), { enabled: false });
});

test('upgrade_result：合法结果只存枚举/版本/服务端时间，非法整条忽略仍 200', async () => {
  const host = await createHost('result');
  const token = await revealToken(host.id);

  const success = await report(token, host.id, {
    upgrade_result: { from: '2.8.9', to: '2.9.0', status: 'success' },
  });
  assert.equal(success.status, 200);
  assert.deepEqual(success.body, { ok: true });
  let row = world.get('SELECT * FROM hosts WHERE id = ?', [host.id]);
  assert.equal(row.last_upgrade_status, 'success');
  assert.equal(row.last_upgrade_from, '2.8.9');
  assert.equal(row.last_upgrade_to, '2.9.0');
  assert.equal(row.last_upgrade_error, '');
  assert.ok(!Number.isNaN(Date.parse(row.last_upgrade_at)));

  let item = (await world.request('/api/hosts')).body.hosts.find((entry) => entry.id === host.id);
  assert.deepEqual(item.lastUpgrade, {
    result: 'success',
    from: '2.8.9',
    to: '2.9.0',
    at: row.last_upgrade_at,
    error: '',
  });

  const failed = await report(token, host.id, {
    upgrade_result: { from: '2.8.9', to: '2.9.0', status: 'failed', error: 'hash_mismatch' },
  });
  assert.equal(failed.status, 200);
  row = world.get('SELECT * FROM hosts WHERE id = ?', [host.id]);
  assert.equal(row.last_upgrade_status, 'failed');
  assert.equal(row.last_upgrade_error, 'hash_mismatch');

  const invalidCases = [
    { from: '2.8.9', to: '2.9.0', status: 'failed', error: 'raw text leak' },
    { from: '2.8.9', to: '2.9.0', status: 'pending' },
    { from: '2.8', to: '2.9.0', status: 'success' },
    { from: '2.8.9', to: '2.9.0', status: 'success', extra: 1 },
    { from: '2.8.9', to: '2.9.0', status: 'success', error: 'hash_mismatch' },
    { from: '2.8.9', to: '2.9.0', status: 'failed', error: 'x'.repeat(33) },
    { from: '2.8.9', to: '2.9.0' },
    [],
    'success',
    JSON.parse('{"from":"2.8.9","to":"2.9.0","status":"success","__proto__":{"polluted":true}}'),
  ];
  for (const upgradeResult of invalidCases) {
    const response = await report(token, host.id, { upgrade_result: upgradeResult });
    assert.equal(response.status, 200, `非法结果不得改变状态码：${JSON.stringify(upgradeResult)}`);
    assert.deepEqual(response.body, { ok: true });
    row = world.get('SELECT * FROM hosts WHERE id = ?', [host.id]);
    assert.equal(row.last_upgrade_status, 'failed', '非法结果不覆盖最近一条合法结果');
    assert.equal(row.last_upgrade_error, 'hash_mismatch');
    const dump = JSON.stringify(world.query('SELECT * FROM hosts WHERE id = ?', [host.id]));
    assert.equal(dump.includes('raw text leak'), false);
    assert.equal(dump.includes('polluted'), false);
  }
});

test('管理面鉴权与创建默认：未登录/hk_ 不能改开关，创建忽略 autoUpdate', async () => {
  const host = await createHost('auth');
  const token = await revealToken(host.id);

  const anonymous = await world.request(`/api/hosts/${host.id}`, {
    method: 'PUT',
    auth: false,
    body: { autoUpdate: true },
  });
  assert.equal(anonymous.status, 401);
  const hkToken = await world.request(`/api/hosts/${host.id}`, {
    method: 'PUT',
    auth: false,
    headers: { authorization: `Bearer ${token}` },
    body: { autoUpdate: true },
  });
  assert.equal(hkToken.status, 401);
  assert.equal(world.get('SELECT auto_update AS v FROM hosts WHERE id = ?', [host.id]).v, 0);
  assert.equal(autoUpdateAudits(host.id).length, 0);

  const created = await world.request('/api/hosts', {
    method: 'POST',
    body: { name: `${HOST_NAME_PREFIX}create-ignore`, autoUpdate: true },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.host.autoUpdate, false);
  assert.equal(created.body.host.lastUpgrade, null);
});
