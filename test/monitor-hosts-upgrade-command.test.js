/*
 * 上报响应升级指令（2.9.0 / AC-04）。
 *
 * 覆盖返回条件矩阵、URL/哈希/签名结构、响应头与体积、否定用例；使用临时
 * HOST_AGENT_ASSET_DIR 产物夹具 + 临时 DATA_DIR（R2-T-H- 前缀），不联网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  HOST_NAME_PREFIX,
  buildReportPayload,
  startHostsWorld,
} from './helpers/monitor-hosts-world.js';
import { createUpgradeAssets, holdPublicAgentVersion } from './helpers/agent-upgrade-assets.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const previousVersion = '2.8.9';
const assets = createUpgradeAssets({ version });
const restorePublic = holdPublicAgentVersion(root, version);
const world = await startHostsWorld({ env: { HOST_AGENT_ASSET_DIR: assets.root } });

test.after(async () => {
  await world.dispose();
  assets.cleanup();
  restorePublic();
});

function setPublicBase(value) {
  world.run(
    `INSERT INTO settings (key, value) VALUES ('public_base_url', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [value],
  );
}

async function createHost(suffix) {
  const response = await world.request('/api/hosts', {
    method: 'POST',
    body: { name: `${HOST_NAME_PREFIX}${suffix}` },
  });
  assert.equal(response.status, 201, response.text);
  return response.body.host;
}

async function updateHost(id, body) {
  return world.request(`/api/hosts/${id}`, { method: 'PUT', body });
}

async function revealToken(id) {
  const response = await world.request(`/api/hosts/${id}/token`, { method: 'POST' });
  assert.equal(response.status, 200);
  return response.body.token;
}

function reportPayload(overrides = {}) {
  return buildReportPayload({
    ts: Math.floor(Date.now() / 1000),
    agent_version: previousVersion,
    arch: 'x86_64',
    ...overrides,
  });
}

async function report(token, hostId, overrides = {}) {
  // 绕过同 token 15 秒限流与时序，让矩阵用例互不干扰。
  world.run('UPDATE hosts SET last_seen_ms = 0, last_ts = 0 WHERE id = ?', [hostId]);
  return world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}` },
    body: reportPayload(overrides),
  });
}

async function expectNoUpgrade(token, hostId, overrides = {}) {
  const response = await report(token, hostId, overrides);
  assert.equal(response.status, 200, response.text);
  assert.equal(Object.hasOwn(response.body, 'upgrade'), false, '不应返回 upgrade 键');
  assert.deepEqual(response.body, { ok: true });
}

test('开关关闭、版本条件与架构矩阵：满足全部条件才返回 upgrade', async () => {
  setPublicBase('https://deck.example.com');
  const host = await createHost('upgrade-matrix');
  const token = await revealToken(host.id);

  await expectNoUpgrade(token, host.id); // 默认关闭

  const enabled = await updateHost(host.id, { autoUpdate: true });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.host.autoUpdate, true);

  const response = await report(token, host.id);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  const upgrade = response.body.upgrade;
  assert.deepEqual(Object.keys(upgrade).sort(), ['arch', 'sha256', 'signature', 'url', 'version']);
  assert.equal(upgrade.version, version);
  assert.equal(upgrade.arch, 'linux-amd64');
  assert.equal(upgrade.sha256, assets.facts['linux-amd64'].sha256);
  assert.equal(upgrade.signature, assets.facts['linux-amd64'].signature);
  assert.equal(upgrade.url, `https://deck.example.com/api/host/agent/${version}/linux-amd64`);
  assert.match(upgrade.sha256, /^[0-9a-f]{64}$/);
  assert.equal(Buffer.from(upgrade.signature, 'base64').length, 64);
  assert.equal(response.text.includes(token), false, '响应不得包含 token');
  assert.ok(Buffer.byteLength(response.text) < 1024, '升级对象应小于 1 KiB');
  assert.ok(Object.hasOwn(response.body, 'ok'));

  await expectNoUpgrade(token, host.id, { agent_version: version }); // 等于最新
  await expectNoUpgrade(token, host.id, { agent_version: '9.9.9' }); // 未来版本
  await expectNoUpgrade(token, host.id, { agent_version: 'dev' });
  await expectNoUpgrade(token, host.id, { agent_version: '2.8' });
  await expectNoUpgrade(token, host.id, { agent_version: '02.9.0' });
  await expectNoUpgrade(token, host.id, { agent_version: undefined });
  await expectNoUpgrade(token, host.id, { arch: 'riscv64' });
  await expectNoUpgrade(token, host.id, { arch: 'arm64', agent_version: version });

  const arm = await report(token, host.id, { arch: 'aarch64' });
  assert.equal(arm.status, 200);
  assert.equal(arm.body.upgrade.arch, 'linux-arm64');
  assert.equal(arm.body.upgrade.sha256, assets.facts['linux-arm64'].sha256);
  assert.equal(
    arm.body.upgrade.url,
    `https://deck.example.com/api/host/agent/${version}/linux-arm64`,
  );
});

test('公开地址：HTTP、非根/`/deck` 前缀与未配置地址一律省略', async () => {
  const host = await createHost('upgrade-origin');
  await updateHost(host.id, { autoUpdate: true });
  const token = await revealToken(host.id);

  setPublicBase('http://deck.example.com');
  await expectNoUpgrade(token, host.id);

  setPublicBase('https://deck.example.com/foo');
  await expectNoUpgrade(token, host.id);

  setPublicBase('https://user:pass@deck.example.com');
  await expectNoUpgrade(token, host.id);

  setPublicBase('https://deck.example.com/deck');
  const deckResponse = await report(token, host.id);
  assert.equal(deckResponse.status, 200);
  assert.equal(
    deckResponse.body.upgrade.url,
    `https://deck.example.com/deck/api/host/agent/${version}/linux-amd64`,
  );

  setPublicBase('');
  await expectNoUpgrade(token, host.id); // 直连 HTTP 请求推导为 http，fail closed

  // 未配置公开地址时，直连 HTTP（非可信代理）不得采信请求 Host：fail closed。
});

test('产物/签名/清单缺失或错配时省略 upgrade 且仍 200', async () => {
  setPublicBase('https://deck.example.com');
  const host = await createHost('upgrade-assets');
  await updateHost(host.id, { autoUpdate: true });
  const token = await revealToken(host.id);

  const sig = path.join(assets.dir, 'linux-amd64.sig');
  const binary = path.join(assets.dir, 'linux-amd64');
  const manifest = path.join(assets.dir, 'SHA256SUMS');
  const originalSig = fs.readFileSync(sig);
  const originalManifest = fs.readFileSync(manifest);

  try {
    fs.rmSync(sig);
    await expectNoUpgrade(token, host.id);
    fs.writeFileSync(sig, originalSig);

    fs.writeFileSync(sig, 'AAAA');
    await expectNoUpgrade(token, host.id);
    fs.writeFileSync(sig, originalSig);

    fs.writeFileSync(sig, `${Buffer.alloc(63).toString('base64')}\n`);
    await expectNoUpgrade(token, host.id);
    fs.writeFileSync(sig, originalSig);

    fs.writeFileSync(
      manifest,
      `${'0'.repeat(64)}  install.sh\n${'1'.repeat(64)}  linux-amd64\n${'2'.repeat(64)}  linux-arm64\n`,
    );
    await expectNoUpgrade(token, host.id);
    fs.writeFileSync(manifest, originalManifest);

    const heldBinary = `${binary}.test-hold`;
    fs.renameSync(binary, heldBinary);
    await expectNoUpgrade(token, host.id);
    fs.renameSync(heldBinary, binary);
  } finally {
    fs.writeFileSync(sig, originalSig);
    fs.writeFileSync(manifest, originalManifest);
    if (!fs.existsSync(binary)) fs.writeFileSync(binary, 'restored');
  }

  const restored = await report(token, host.id);
  assert.equal(restored.status, 200);
  assert.ok(restored.body.upgrade, '恢复产物后应重新返回 upgrade');
});

test('错误响应与非 200 一律不带 upgrade', async () => {
  setPublicBase('https://deck.example.com');
  const host = await createHost('upgrade-errors');
  const token = await revealToken(host.id);

  const unauthorized = await world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: 'Bearer bogus' },
    body: reportPayload(),
  });
  assert.equal(unauthorized.status, 401);
  assert.equal(Object.hasOwn(unauthorized.body, 'upgrade'), false);

  const badField = await world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}` },
    body: { ...reportPayload(), upgradeUrl: 'https://evil.example.com' },
  });
  assert.equal(badField.status, 400);
  assert.equal(Object.hasOwn(badField.body, 'upgrade'), false);

  world.run('UPDATE hosts SET last_ts = ? WHERE id = ?', [
    Math.floor(Date.now() / 1000) + 10_000,
    host.id,
  ]);
  const conflict = await world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}` },
    body: reportPayload(),
  });
  assert.equal(conflict.status, 409);
  assert.equal(Object.hasOwn(conflict.body, 'upgrade'), false);
});
