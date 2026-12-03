/*
 * 接入新方式在 secret.key 缺失/不匹配时返回 503（2.8.1）。
 * 同一 DATA_DIR 重启：删除 secret.key 后新进程会生成新 key，旧主机 token 不可解，
 * 短链接生成/脚本/离线包必须 503，不静默改用新 key、不输出 token。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { HOST_NAME_PREFIX, startHostsWorld } from './helpers/monitor-hosts-world.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const assetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-secret-assets-'));
const versionDir = path.join(assetDir, version);
fs.mkdirSync(versionDir, { recursive: true });
fs.copyFileSync(path.join(root, 'agent', 'install.sh'), path.join(versionDir, 'install.sh'));
fs.writeFileSync(path.join(versionDir, 'linux-amd64'), '#!/bin/sh\necho 1\n');
fs.writeFileSync(path.join(versionDir, 'linux-arm64'), '#!/bin/sh\necho 1\n');

let world = await startHostsWorld({ env: { HOST_AGENT_ASSET_DIR: assetDir } });
const dataDir = world.dataDir;
test.after(async () => {
  await world.dispose();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(assetDir, { recursive: true, force: true });
});

const BASE = 'https://panel.example.com';

test('secret.key 删除并重启后：短链接生成、.sh、离线包均 503', async () => {
  const created = await world.request('/api/hosts', {
    method: 'POST',
    body: { name: `${HOST_NAME_PREFIX}secret`, group: '' },
  });
  assert.equal(created.status, 201, created.text);
  const hostId = created.body.host.id;

  await world.stop();
  fs.rmSync(path.join(dataDir, 'secret.key'), { force: true });
  world = await startHostsWorld({
    providedDataDir: dataDir,
    env: { HOST_AGENT_ASSET_DIR: assetDir },
  });

  const link = await world.request(`/api/hosts/${hostId}/install-link`, {
    method: 'POST',
    body: { base: BASE },
  });
  assert.equal(link.status, 503);
  const script = await world.request(`/api/hosts/${hostId}/install-script`, {
    headers: { 'x-subdeck-base': BASE },
  });
  assert.equal(script.status, 503);
  const bundle = await world.request(`/api/hosts/${hostId}/offline-package`, {
    headers: { 'x-subdeck-base': BASE },
  });
  assert.equal(bundle.status, 503);
  for (const response of [link, script, bundle]) {
    assert.equal(response.text.includes('hk_'), false);
  }
  assert.equal(
    world.get('SELECT COUNT(*) AS n FROM host_install_links WHERE host_id = ?', [hostId]).n,
    0,
  );
});
