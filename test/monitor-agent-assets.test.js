/*
 * 采集器产物多版本查找（2.8.1 返工，AC-12 旧产物保留）：
 * - HOST_AGENT_ASSET_DIR 作为旧版本只读目录，与镜像内置 public/agent 同时参与查找；
 * - 旧版本与当前版本四件均可下载，缺失版本 404，缓存头沿用既有口径；
 * - 非法版本/文件名、目录穿越与符号链接一律拒绝。
 * 使用临时 DATA_DIR 与临时资产目录，不读写仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startHostsWorld } from './helpers/monitor-hosts-world.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import { AGENT_VERSION as version } from '../src/shared/agent-version.js';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-assets-unit-'));
process.env.DATA_DIR = dataDir;
const assetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-assets-multi-'));
process.env.HOST_AGENT_ASSET_DIR = assetDir;
const { agentAssetRoots, resolveAgentAssetPath } =
  await import('../src/modules/monitor-hosts/agent-assets.js');

const LEGACY = '0.9.9';
const MISSING = '9.9.8';

function writeAsset(ver, name, body) {
  const dir = path.join(assetDir, ver);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), body);
}

function seedVersion(ver, tag) {
  writeAsset(ver, 'install.sh', `#!/bin/sh\necho ${tag}\n`);
  writeAsset(ver, 'SHA256SUMS', `${'0'.repeat(64)}  install.sh\n`);
  writeAsset(ver, 'linux-amd64', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2, 3]));
  writeAsset(ver, 'linux-arm64', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 9, 8]));
}

seedVersion(LEGACY, 'legacy');
seedVersion(version, 'current');

const world = await startHostsWorld({ env: { HOST_AGENT_ASSET_DIR: assetDir } });
test.after(async () => {
  await world.dispose();
  fs.rmSync(assetDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  delete process.env.HOST_AGENT_ASSET_DIR;
});

test('产物根目录包含内置 public/agent 与配置的旧版本目录', () => {
  const roots = agentAssetRoots();
  assert.equal(roots[0], path.join(root, 'public', 'agent'));
  assert.ok(roots.includes(assetDir));
  assert.equal(new Set(roots).size, roots.length, '根目录不得重复');
});

test('旧版本四件与当前版本可从配置目录/内置目录查找', () => {
  for (const name of ['install.sh', 'SHA256SUMS', 'linux-amd64', 'linux-arm64']) {
    const legacy = resolveAgentAssetPath(LEGACY, name);
    assert.equal(legacy, path.join(assetDir, LEGACY, name), name);
    const current = resolveAgentAssetPath(version, name);
    assert.ok(current, `当前版本 ${name} 应可查找`);
    assert.ok(fs.statSync(current).isFile());
  }
});

test('路径穿越、非法版本/文件名与符号链接一律拒绝', () => {
  for (const [ver, name] of [
    ['../0.9.9', 'install.sh'],
    ['0.9.9/../..', 'install.sh'],
    [`${LEGACY}\n`, 'install.sh'],
    ['1.2', 'install.sh'],
    [LEGACY, '../install.sh'],
    [LEGACY, '../../etc/passwd'],
    [LEGACY, 'install.sh/../../etc/passwd'],
    [LEGACY, 'linux-amd64/'],
    [LEGACY, 42],
  ]) {
    assert.equal(resolveAgentAssetPath(ver, name), null, `${String(ver)} ${String(name)}`);
  }
  const symlinkDir = path.join(assetDir, '7.7.7');
  fs.mkdirSync(symlinkDir, { recursive: true });
  fs.symlinkSync(path.join(assetDir, LEGACY, 'install.sh'), path.join(symlinkDir, 'install.sh'));
  assert.equal(resolveAgentAssetPath('7.7.7', 'install.sh'), null, '符号链接必须拒绝');
});

test('产物端点：旧版本与当前版本 200、缺失版本 404、路径穿越 404', async () => {
  const legacy = await world.request(`/api/v1/host/agent/${LEGACY}/install.sh`, { auth: false });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers['content-type'], 'text/x-shellscript');
  assert.match(legacy.headers['cache-control'], /immutable/);
  assert.equal(legacy.text, '#!/bin/sh\necho legacy\n');

  const sums = await world.request(`/api/v1/host/agent/${LEGACY}/SHA256SUMS`, { auth: false });
  assert.equal(sums.status, 200);
  assert.equal(sums.headers['cache-control'], 'no-store');

  const binary = await world.request(`/api/v1/host/agent/${LEGACY}/linux-amd64`, {
    auth: false,
  });
  assert.equal(binary.status, 200);
  assert.deepEqual([...binary.buffer], [0x7f, 0x45, 0x4c, 0x46, 0, 1, 2, 3]);

  // 4.1 起旧 /deck 前缀不再提供产物副本：统一 404。
  const deck = await world.request(`/deck/api/v1/host/agent/${LEGACY}/linux-arm64`, {
    auth: false,
  });
  assert.equal(deck.status, 404);
  assert.equal(deck.headers.location, undefined);

  const current = await world.request(`/api/v1/host/agent/${version}/install.sh`, { auth: false });
  assert.equal(current.status, 200);
  assert.equal(current.headers['content-type'], 'text/x-shellscript');

  const missing = await world.request(`/api/v1/host/agent/${MISSING}/install.sh`, { auth: false });
  assert.equal(missing.status, 404);
  assert.equal(missing.headers['cache-control'], 'no-store');

  for (const pathname of [
    `/api/v1/host/agent/..%2F${LEGACY}%2F..%2F..%2Fetc/passwd`,
    `/api/v1/host/agent/${LEGACY}%2F..%2F..%2FSHA256SUMS`,
    `/api/v1/host/agent/..%2Fpackage.json`,
  ]) {
    const response = await world.request(pathname, { auth: false });
    assert.equal(response.status, 404, pathname);
  }
  const symlink = await world.request('/api/v1/host/agent/7.7.7/install.sh', { auth: false });
  assert.equal(symlink.status, 404);
});
