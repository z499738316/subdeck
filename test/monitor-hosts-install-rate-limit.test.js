/*
 * 接入新方式限流（2.8.1）：短链接 30/min、.sh 20/min、离线包 5/min；超限 429 +
 * Retry-After 且不返回文件；伪造 X-Forwarded-For 不能绕过（TRUST_PROXY 为空）。
 * 独立进程与独立临时 DATA_DIR，避免与生命周期用例共享限流计数。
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
const installScriptSource = fs.readFileSync(path.join(root, 'agent', 'install.sh'), 'utf8');
const assetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-rate-assets-'));
const versionDir = path.join(assetDir, version);
fs.mkdirSync(versionDir, { recursive: true });
fs.writeFileSync(path.join(versionDir, 'install.sh'), installScriptSource);
fs.writeFileSync(path.join(versionDir, 'linux-amd64'), `#!/bin/sh\necho ${version}\n`);
fs.writeFileSync(path.join(versionDir, 'linux-arm64'), `#!/bin/sh\necho ${version}\n`);

const world = await startHostsWorld({ env: { HOST_AGENT_ASSET_DIR: assetDir } });
test.after(async () => {
  await world.dispose();
  fs.rmSync(assetDir, { recursive: true, force: true });
});

const BASE = 'https://panel.example.com';

async function createHost() {
  const response = await world.request('/api/hosts', {
    method: 'POST',
    body: { name: `${HOST_NAME_PREFIX}rate-${Date.now()}`, group: '' },
  });
  assert.equal(response.status, 201, response.text);
  return response.body.host;
}

function assertRetryAfter(response) {
  assert.equal(response.status, 429);
  const retryAfter = Number(response.headers['retry-after']);
  assert.ok(
    Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60,
    String(retryAfter),
  );
  assert.equal(response.text.includes('hk_'), false);
}

test('短链接兑换：随机 id 第 31 次起 429，伪造 XFF 不能绕过', async () => {
  for (let i = 0; i < 30; i += 1) {
    const id = `${String(i).padStart(2, '0')}${'A'.repeat(30)}`;
    const response = await world.request(`/i/${id}`, {
      auth: false,
      headers: { 'x-forwarded-for': `203.0.113.${i}` },
    });
    assert.equal(response.status, 404);
  }
  const blocked = await world.request(`/i/${'A'.repeat(32)}`, {
    auth: false,
    headers: { 'x-forwarded-for': '198.51.100.9' },
  });
  assertRetryAfter(blocked);
});

test('.sh 下载：第 21 次起 429 且不返回脚本', async () => {
  const host = await createHost();
  for (let i = 0; i < 20; i += 1) {
    const response = await world.request(`/api/hosts/${host.id}/install-script`, {
      headers: { 'x-subdeck-base': BASE },
    });
    assert.equal(response.status, 200);
  }
  const blocked = await world.request(`/api/hosts/${host.id}/install-script`, {
    headers: { 'x-subdeck-base': BASE },
  });
  assertRetryAfter(blocked);
  assert.equal(blocked.text.includes('SUBDECK_AGENT_TOKEN'), false);
});

test('离线包下载：第 6 次起 429 且不返回 gzip', async () => {
  const host = await createHost();
  for (let i = 0; i < 5; i += 1) {
    const response = await world.request(`/api/hosts/${host.id}/offline-package`, {
      headers: { 'x-subdeck-base': BASE },
    });
    assert.equal(response.status, 200);
  }
  const blocked = await world.request(`/api/hosts/${host.id}/offline-package`, {
    headers: { 'x-subdeck-base': BASE },
  });
  assertRetryAfter(blocked);
  assert.notEqual(blocked.headers['content-type'], 'application/gzip');
});
