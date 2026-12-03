/*
 * 主机接入新方式 API（2.8.1）：
 * - 一次性短链接：生成响应不含 token/主机信息、DB 只存哈希、GET 一次即消耗、
 *   过期/轮换/删除/重新生成失效、失败响应一致、HEAD/其他方法 405 不消耗；
 * - .sh 下载：管理员会话、附件文件名安全化、no-store、内容含 token/基地址/版本/
 *   探测目标、审计与日志不含 token；
 * - 离线包：恰好 4 个 tar 条目、SHA256SUMS 覆盖三文件、install.sh 与 .sh 同源、
 *   响应头与文件名不含 token；
 * - 日志/DB/审计扫描无完整 token 与短链接 id。
 * 所有资产来自临时 HOST_AGENT_ASSET_DIR，不读写仓库 data/。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { HOST_NAME_PREFIX, startHostsWorld } from './helpers/monitor-hosts-world.js';
import { SHORT_COMPAT_JUDGE } from '../src/modules/monitor-hosts/install-command.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const installScriptSource = fs.readFileSync(path.join(root, 'agent', 'install.sh'), 'utf8');
const assetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-access-assets-'));
const versionDir = path.join(assetDir, version);
fs.mkdirSync(versionDir, { recursive: true });
fs.writeFileSync(path.join(versionDir, 'install.sh'), installScriptSource);
fs.writeFileSync(path.join(versionDir, 'linux-amd64'), `#!/bin/sh\necho ${version}\n`, {
  mode: 0o755,
});
fs.writeFileSync(path.join(versionDir, 'linux-arm64'), `#!/bin/sh\necho ${version}\n`, {
  mode: 0o755,
});

const emptyAssetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-access-empty-'));
const world = await startHostsWorld({ env: { HOST_AGENT_ASSET_DIR: assetDir } });
test.after(async () => {
  await world.dispose();
  fs.rmSync(assetDir, { recursive: true, force: true });
  fs.rmSync(emptyAssetDir, { recursive: true, force: true });
});

const BASE = 'https://panel.example.com/deck';

async function createHost(name = `${HOST_NAME_PREFIX}access`) {
  const response = await world.request('/api/hosts', {
    method: 'POST',
    body: { name, group: 'lab' },
  });
  assert.equal(response.status, 201, response.text);
  return response.body.host;
}

async function revealToken(id) {
  const response = await world.request(`/api/hosts/${id}/token`, { method: 'POST' });
  assert.equal(response.status, 200);
  return response.body.token;
}

function linkPath(url) {
  const parsed = new URL(url);
  return `${parsed.pathname}`;
}

async function createLink(hostId, base = BASE) {
  const response = await world.request(`/api/hosts/${hostId}/install-link`, {
    method: 'POST',
    body: { base },
  });
  assert.equal(response.status, 200, response.text);
  return response.body;
}

function redeem(url) {
  return world.request(linkPath(url), { auth: false });
}

function assertNoSecretHeaders(headers) {
  const serialized = JSON.stringify(headers);
  assert.doesNotMatch(serialized, /hk_[A-Za-z0-9]{32,}/);
}

/** 生成脚本的标记只在首部 5 行生效（主体包含检测代码字面量）。 */
function headerOf(text) {
  return text.split('\n').slice(0, 5).join('\n');
}

test('短链接生成：链接不含 token/主机名，DB 只存 id 哈希与 token 哈希', async () => {
  const host = await createHost(`${HOST_NAME_PREFIX}link-shape`);
  const token = await revealToken(host.id);
  const link = await createLink(host.id);
  assert.match(link.url, /^https:\/\/panel\.example\.com\/deck\/i\/[A-Za-z0-9]{32}$/);
  assert.equal(link.version, version);
  assert.equal(link.sudo, `curl -fsSL '${link.url}' | sudo sh`);
  assert.equal(link.root, `curl -fsSL '${link.url}' | sh`);
  assert.equal(link.compat, `curl -fsSL '${link.url}' | sh -c '${SHORT_COMPAT_JUDGE}'`);
  assert.match(link.compat, /需要 root 或 sudo 权限/);
  assert.match(link.compat, /command -v sudo/);
  assert.match(link.compat, /id -u/);
  for (const text of [link.sudo, link.root, link.compat]) {
    assert.equal(text.includes('bash'), false, '短命令统一 POSIX sh，不依赖 bash');
  }
  const expiresIn = Date.parse(link.expiresAt) - Date.now();
  assert.ok(expiresIn > 29 * 60_000 && expiresIn <= 30 * 60_000, String(expiresIn));
  const serialized = JSON.stringify(link);
  assert.equal(serialized.includes(token), false);
  assert.equal(serialized.includes(host.name), false);
  assert.equal(serialized.includes(host.tokenHint), false);

  const id = link.url.split('/').pop();
  const row = world.get('SELECT * FROM host_install_links WHERE host_id = ?', [host.id]);
  assert.equal(
    row.id_hash,
    crypto.createHash('sha256').update(id).digest('hex'),
    'DB 只存 id 哈希',
  );
  assert.notEqual(row.id_hash, id);
  assert.equal(row.token_hash, crypto.createHash('sha256').update(token).digest('hex'));
  assert.equal(row.base_url, BASE);
  const admin = JSON.stringify(world.query('SELECT * FROM host_install_links'));
  assert.equal(admin.includes(id), false, 'DB 不得出现完整 id');
  assert.equal(admin.includes(token), false, 'DB 不得出现完整 token');
  const audits = world.query("SELECT detail FROM audit_logs WHERE action = 'host.install_link'");
  assert.ok(audits.length >= 1);
  for (const audit of audits) {
    assert.equal(String(audit.detail).includes(token), false);
    assert.equal(String(audit.detail).includes(id), false);
  }
});

test('兑换：200 脚本含 token/基地址/探测目标；第二次、过期、未知 id 一致失败；HEAD 不消耗', async () => {
  const host = await createHost(`${HOST_NAME_PREFIX}redeem`);
  const token = await revealToken(host.id);
  const link = await createLink(host.id);
  const id = link.url.split('/').pop();

  const head = await world.request(linkPath(link.url), { method: 'HEAD', auth: false });
  assert.equal(head.status, 405);
  assert.equal(head.headers.allow, 'GET');
  const post = await world.request(linkPath(link.url), { method: 'POST', auth: false });
  assert.equal(post.status, 405);

  const first = await redeem(link.url);
  assert.equal(first.status, 200, first.text);
  assert.match(first.headers['content-type'], /^text\/x-shellscript/);
  assert.equal(first.headers['cache-control'], 'no-store');
  for (const expected of [token, BASE, version, '223.5.5.5', '--proto', 'SHA256SUMS']) {
    assert.ok(first.text.includes(expected), `脚本缺少 ${expected}`);
  }
  assert.equal(first.text.includes('sudo'), false, '响应体按 root 形态执行，不含 sudo 包装');
  assertNoSecretHeaders(first.headers);

  const second = await redeem(link.url);
  const random = await redeem(`https://panel.example.com/deck/i/${'Z'.repeat(32)}`);
  assert.equal(second.status, 404);
  assert.equal(random.status, 404);
  assert.equal(second.text, random.text);
  for (const key of ['content-type', 'cache-control', 'x-content-type-options']) {
    assert.equal(second.headers[key], random.headers[key], key);
  }
  assert.equal(second.text.includes(token), false);
  assert.equal(second.text.includes(host.name), false);

  const expiredHost = await createHost(`${HOST_NAME_PREFIX}expired`);
  const expiredLink = await createLink(expiredHost.id);
  world.run('UPDATE host_install_links SET expires_ms = ? WHERE host_id = ?', [
    Date.now() - 1000,
    expiredHost.id,
  ]);
  const expired = await redeem(expiredLink.url);
  assert.equal(expired.status, 404);
  assert.equal(expired.text, random.text);
  assert.equal(expired.headers['cache-control'], 'no-store');
  assert.equal(id.length, 32);
});

test('重新生成、token 轮换、删除主机后旧链接失效；新链接使用新 token', async () => {
  const host = await createHost(`${HOST_NAME_PREFIX}lifecycle`);
  const first = await createLink(host.id);
  const second = await createLink(host.id);
  assert.notEqual(first.url, second.url);
  assert.equal((await redeem(first.url)).status, 404, '重新生成后旧链接失效');
  assert.equal((await redeem(second.url)).status, 200);

  const third = await createLink(host.id);
  await world.request(`/api/hosts/${host.id}/rotate`, { method: 'POST' });
  assert.equal((await redeem(third.url)).status, 404, '轮换后旧链接失效');
  const newToken = await revealToken(host.id);
  const fourth = await createLink(host.id);
  const redeemed = await redeem(fourth.url);
  assert.equal(redeemed.status, 200);
  assert.ok(redeemed.text.includes(newToken));

  const fifth = await createLink(host.id);
  const deleted = await world.request(`/api/hosts/${host.id}`, {
    method: 'DELETE',
    body: { confirmName: host.name },
  });
  assert.equal(deleted.status, 200);
  assert.equal((await redeem(fifth.url)).status, 404, '删除主机后链接失效');
  assert.equal(
    world.get('SELECT COUNT(*) AS n FROM host_install_links WHERE host_id = ?', [host.id]).n,
    0,
  );
});

test('下载 .sh：管理员会话、附件与安全文件名、内容含 token、审计无 token', async () => {
  const host = await createHost(`${HOST_NAME_PREFIX}中文 主机`);
  const token = await revealToken(host.id);
  const response = await world.request(`/api/hosts/${host.id}/install-script`, {
    headers: { 'x-subdeck-base': BASE },
  });
  assert.equal(response.status, 200, response.text);
  assert.match(response.headers['content-type'], /^text\/x-shellscript/);
  assert.equal(response.headers['cache-control'], 'no-store');
  const disposition = response.headers['content-disposition'];
  assert.match(disposition, /^attachment; filename="subdeck-agent-[\w.-]+\.sh"$/);
  assert.equal(disposition.includes(token), false);
  assertNoSecretHeaders(response.headers);
  for (const expected of [
    token,
    BASE,
    version,
    '223.5.5.5',
    '# SUBDECK_AGENT_ONLINE_ONLY=1',
    'detect_offline',
    'run_install',
    '--uninstall',
  ]) {
    assert.ok(response.text.includes(expected), `.sh 缺少 ${expected}`);
  }
  assert.equal(headerOf(response.text).includes('SUBDECK_AGENT_OFFLINE_PACKAGE'), false);
  assert.ok(headerOf(response.text).includes('SUBDECK_AGENT_ONLINE_ONLY=1'));
  assert.match(response.text, /^#!\/bin\/sh\n/);

  const audits = world.query(
    "SELECT detail, target_name FROM audit_logs WHERE action = 'host.install_script'",
  );
  assert.ok(audits.some((row) => row.target_name === host.name));
  for (const row of audits) {
    assert.equal(String(row.detail).includes(token), false);
    assert.equal(String(row.target_name).includes(token), false);
  }
});

test('离线包：恰好 4 条目、清单覆盖三文件、install.sh 带离线标记与 token、响应无 token', async () => {
  const host = await createHost(`${HOST_NAME_PREFIX}bundle`);
  const token = await revealToken(host.id);
  const bundle = await world.request(`/api/hosts/${host.id}/offline-package`, {
    headers: { 'x-subdeck-base': BASE },
  });
  assert.equal(bundle.status, 200, bundle.text);
  assert.equal(bundle.headers['content-type'], 'application/gzip');
  assert.equal(bundle.headers['cache-control'], 'no-store');
  const disposition = bundle.headers['content-disposition'];
  assert.match(
    disposition,
    new RegExp(
      `^attachment; filename="subdeck-agent-[\\w.-]+-${version.replace(/\./g, '\\.')}\\.tar\\.gz"$`,
    ),
  );
  assert.equal(disposition.includes(token), false);
  assertNoSecretHeaders(bundle.headers);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-bundle-'));
  try {
    const archive = path.join(workDir, 'agent.tar.gz');
    fs.writeFileSync(archive, bundle.buffer);
    const listed = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' });
    assert.equal(listed.status, 0, listed.stderr);
    assert.deepEqual(listed.stdout.trim().split('\n'), [
      'install.sh',
      'linux-amd64',
      'linux-arm64',
      'SHA256SUMS',
    ]);
    const extractDir = path.join(workDir, 'extract');
    fs.mkdirSync(extractDir);
    const extracted = spawnSync('tar', ['-xzf', archive, '-C', extractDir], { encoding: 'utf8' });
    assert.equal(extracted.status, 0, extracted.stderr);
    const manifest = fs.readFileSync(path.join(extractDir, 'SHA256SUMS'), 'utf8').trim();
    const lines = manifest.split('\n');
    assert.equal(lines.length, 3);
    for (const line of lines) {
      const [digest, name] = line.split('  ');
      assert.match(name, /^(install\.sh|linux-amd64|linux-arm64)$/);
      const actual = crypto
        .createHash('sha256')
        .update(fs.readFileSync(path.join(extractDir, name)))
        .digest('hex');
      assert.equal(actual, digest, `${name} 哈希不一致`);
    }
    const packageScript = fs.readFileSync(path.join(extractDir, 'install.sh'), 'utf8');
    assert.ok(packageScript.includes(token));
    assert.ok(packageScript.includes('detect_offline'));
    assert.ok(headerOf(packageScript).includes('SUBDECK_AGENT_OFFLINE_PACKAGE=1'));
    assert.equal(headerOf(packageScript).includes('ONLINE_ONLY'), false);
    assert.equal(packageScript.includes(BASE), true);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('基地址校验：非 HTTPS、非根/ deck 前缀、缺失一律 400', async () => {
  const host = await createHost(`${HOST_NAME_PREFIX}base`);
  const cases = [
    ['http://panel.example.com', 400],
    ['https://panel.example.com/other', 400],
    ['', 400],
    [undefined, 400],
  ];
  for (const [base, status] of cases) {
    const link = await world.request(`/api/hosts/${host.id}/install-link`, {
      method: 'POST',
      body: base === undefined ? {} : { base },
    });
    assert.equal(link.status, status, String(base));
    const script = await world.request(`/api/hosts/${host.id}/install-script`, {
      headers: base === undefined ? {} : { 'x-subdeck-base': String(base) },
    });
    assert.equal(script.status, status, `script ${String(base)}`);
  }
  const bundle = await world.request(`/api/hosts/${host.id}/offline-package`, {
    headers: { 'x-subdeck-base': 'http://panel.example.com' },
  });
  assert.equal(bundle.status, 400);
});

test('新管理接口未登录与 hk_ Bearer 均 401', async () => {
  const host = await createHost(`${HOST_NAME_PREFIX}auth`);
  const token = await revealToken(host.id);
  const endpoints = [
    ['POST', `/api/hosts/${host.id}/install-link`],
    ['GET', `/api/hosts/${host.id}/install-script`],
    ['GET', `/api/hosts/${host.id}/offline-package`],
  ];
  for (const [method, pathname] of endpoints) {
    const anonymous = await world.request(pathname, {
      method,
      auth: false,
      headers: { 'x-subdeck-base': BASE },
      body: method === 'POST' ? { base: BASE } : undefined,
    });
    assert.equal(anonymous.status, 401, `${method} ${pathname}`);
    const withHostToken = await world.request(pathname, {
      method,
      auth: false,
      headers: { authorization: `Bearer ${token}`, 'x-subdeck-base': BASE },
      body: method === 'POST' ? { base: BASE } : undefined,
    });
    assert.equal(withHostToken.status, 401, `${method} ${pathname} + hk_`);
  }
});

test('配置目录无产物时回退当前版本内置产物，两处都缺失时 503 且不生成含 token 文件', async () => {
  const emptyWorld = await startHostsWorld({ env: { HOST_AGENT_ASSET_DIR: emptyAssetDir } });
  // public/agent 是构建产物：本机已构建当前版本时按回退语义返回 200，否则 503。
  const bundledReady = ['install.sh', 'linux-amd64', 'linux-arm64'].every((name) =>
    fs.existsSync(path.join(root, 'public', 'agent', version, name)),
  );
  try {
    const created = await emptyWorld.request('/api/hosts', {
      method: 'POST',
      body: { name: `${HOST_NAME_PREFIX}no-asset`, group: '' },
    });
    assert.equal(created.status, 201);
    const id = created.body.host.id;
    for (const pathname of [
      `/api/hosts/${id}/install-script`,
      `/api/hosts/${id}/offline-package`,
    ]) {
      const response = await emptyWorld.request(pathname, {
        headers: { 'x-subdeck-base': BASE },
      });
      if (bundledReady) {
        assert.equal(response.status, 200, `${pathname}（内置产物可用时应回退）`);
        continue;
      }
      assert.equal(response.status, 503, pathname);
      assert.equal(response.text.includes('hk_'), false);
    }
  } finally {
    await emptyWorld.dispose();
  }
});

test('应用日志与 DB 文件无完整 token / 短链接 id', async () => {
  const host = await createHost(`${HOST_NAME_PREFIX}scan`);
  const token = await revealToken(host.id);
  const link = await createLink(host.id);
  await redeem(link.url);
  await world.request(`/api/hosts/${host.id}/install-script`, {
    headers: { 'x-subdeck-base': BASE },
  });
  const id = link.url.split('/').pop();
  const logs = world.getLog();
  assert.equal(logs.includes(token), false, '应用日志不得含 token');
  assert.equal(logs.includes(id), false, '应用日志不得含短链接 id');
  const dbBytes = Buffer.concat(world.databaseFileBuffers());
  assert.equal(dbBytes.includes(Buffer.from(token)), false, 'DB 文件不得含 token 明文');
  assert.equal(dbBytes.includes(Buffer.from(id)), false, 'DB 文件不得含完整短链接 id');
});

test('采集器 .sig 不公开：公开路由 404，四件公开产物行为不变', async () => {
  fs.writeFileSync(path.join(versionDir, 'linux-amd64.sig'), 'R2-T-H-signature\n');
  fs.writeFileSync(path.join(versionDir, 'linux-arm64.sig'), 'R2-T-H-signature\n');
  for (const file of ['linux-amd64.sig', 'linux-arm64.sig']) {
    const response = await world.request(`/api/host/agent/${version}/${file}`, { auth: false });
    assert.equal(response.status, 404, `${file} 不得公开下载`);
  }
  for (const file of ['install.sh', 'SHA256SUMS', 'linux-amd64', 'linux-arm64']) {
    const response = await world.request(`/api/host/agent/${version}/${file}`, { auth: false });
    assert.ok(response.status === 200 || response.status === 404, `${file} 状态异常`);
  }
});

const REDEEM_ACTION = 'host.install_link.redeem';

function redeemAudits() {
  return world.query('SELECT * FROM audit_logs WHERE action = ? ORDER BY id', [REDEEM_ACTION]);
}

function assertRedeemAudit(row, { result, hostId = null, token = '', linkId = '' }) {
  assert.equal(row.action, REDEEM_ACTION);
  assert.equal(row.target_type, 'host');
  assert.equal(row.target_id, hostId);
  assert.equal(row.target_name, '');
  assert.deepEqual(JSON.parse(String(row.detail)), { result });
  assert.equal(row.username, '');
  assert.equal(row.ip, '');
  assert.equal(row.user_agent, '');
  const created = Date.parse(String(row.created_at));
  assert.ok(Math.abs(Date.now() - created) <= 5000, `created_at=${row.created_at}`);
  const serialized = JSON.stringify(row);
  if (token) assert.equal(serialized.includes(token), false, '审计不得含 token');
  if (linkId) assert.equal(serialized.includes(linkId), false, '审计不得含链接 id');
  assert.equal(serialized.includes('panel.example.com'), false, '审计不得含基地址');
  assert.equal(serialized.includes('R2-T-H-'), false, '审计不得含主机名');
}

test('兑换审计：成功记 host_id，二次 GET 记 used；字段仅 result/host_id/server time', async () => {
  const base = redeemAudits().length;
  const host = await createHost(`${HOST_NAME_PREFIX}audit-success`);
  const token = await revealToken(host.id);
  const link = await createLink(host.id);
  const id = link.url.split('/').pop();

  const first = await redeem(link.url);
  assert.equal(first.status, 200, first.text);
  let rows = redeemAudits();
  assert.equal(rows.length, base + 1);
  assertRedeemAudit(rows[base], { result: 'success', hostId: host.id, token, linkId: id });

  const second = await redeem(link.url);
  assert.equal(second.status, 404);
  assert.equal(second.text, 'Not Found');
  rows = redeemAudits();
  assert.equal(rows.length, base + 2);
  assertRedeemAudit(rows[base + 1], { result: 'used', token, linkId: id });
});

test('兑换审计：used/expired/token_mismatch 记录；not_found、非法 id 与 405 不写', async () => {
  const base = redeemAudits().length;
  const unknown = await redeem(`https://panel.example.com/deck/i/${'Q'.repeat(32)}`);
  assert.equal(unknown.status, 404);
  assert.equal(redeemAudits().length, base, 'not_found 不写审计');
  const invalidShape = await world.request('/i/xxx', { auth: false });
  assert.equal(invalidShape.status, 404);
  assert.equal(redeemAudits().length, base, '格式非法 id 不写审计');

  const host = await createHost(`${HOST_NAME_PREFIX}audit-used`);
  const link = await createLink(host.id);
  const head = await world.request(linkPath(link.url), { method: 'HEAD', auth: false });
  assert.equal(head.status, 405, 'HEAD 不消耗');
  assert.equal(redeemAudits().length, base, 'HEAD 405 不写审计');
  assert.equal((await redeem(link.url)).status, 200);
  world.run('UPDATE host_install_links SET expires_ms = ? WHERE host_id = ?', [
    Date.now() - 1000,
    host.id,
  ]);
  assert.equal((await redeem(link.url)).status, 404, 'used 优先于 expired');

  const expiredHost = await createHost(`${HOST_NAME_PREFIX}audit-expired`);
  const expiredLink = await createLink(expiredHost.id);
  world.run('UPDATE host_install_links SET expires_ms = ? WHERE host_id = ?', [
    Date.now() - 1000,
    expiredHost.id,
  ]);
  assert.equal((await redeem(expiredLink.url)).status, 404);

  const rotatedHost = await createHost(`${HOST_NAME_PREFIX}audit-rotated`);
  const rotatedLink = await createLink(rotatedHost.id);
  await world.request(`/api/hosts/${rotatedHost.id}/rotate`, { method: 'POST' });
  assert.equal((await redeem(rotatedLink.url)).status, 404);

  const rows = redeemAudits().slice(base);
  assert.deepEqual(
    rows.map((row) => [JSON.parse(String(row.detail)).result, row.target_id]),
    [
      ['success', host.id],
      ['used', null],
      ['expired', null],
      ['token_mismatch', null],
    ],
  );
  assertRedeemAudit(rows[0], { result: 'success', hostId: host.id });
  assertRedeemAudit(rows[1], { result: 'used' });
  assertRedeemAudit(rows[2], { result: 'expired' });
  assertRedeemAudit(rows[3], { result: 'token_mismatch' });
});

test('兑换限流 429：不写审计、不消耗链接', async () => {
  const host = await createHost(`${HOST_NAME_PREFIX}audit-limited`);
  const link = await createLink(host.id);
  let limited = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const response = await world.request('/i/xxx', { auth: false });
    if (response.status === 429) {
      limited = response;
      break;
    }
    assert.equal(response.status, 404);
  }
  assert.ok(limited, '应触发安装短链接 per-IP 限流');
  const before = redeemAudits().length;
  const blocked = await redeem(link.url);
  assert.equal(blocked.status, 429);
  assert.equal(redeemAudits().length, before, '限流请求不写审计');
  const row = world.get('SELECT used_ms FROM host_install_links WHERE host_id = ?', [host.id]);
  assert.equal(row.used_ms, null, '限流不消耗链接');
});
