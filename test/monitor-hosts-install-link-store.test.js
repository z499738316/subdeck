/*
 * 一次性安装短链接存储层与限流器单元测试（2.8.1）。
 *
 * - id 只存 SHA-256、同主机只保留 1 个、GET 一次即消耗、过期/token 轮换/删除失效；
 * - 已用/过期由每小时清理任务删除（残留最长约 1 小时）；未用未过期不清理；
 * - 限流固定窗口、Retry-After、容量上限与 O(1) 淘汰。
 * 使用临时 DATA_DIR，不读写仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-linkstore-'));
process.env.DATA_DIR = dataDir;

const { db } = await import('../src/db.js');
const {
  INSTALL_LINK_TTL_MS,
  createInstallLinkRow,
  deleteStaleInstallLinks,
  hashInstallLinkId,
  installLinkIdFromPath,
  redeemInstallLink,
} = await import('../src/modules/monitor-hosts/install-link.js');
const { runHostSampleCleanup } = await import('../src/modules/monitor-hosts/retention.js');
const { createFixedWindowLimiter } = await import('../src/modules/monitor-hosts/rate-limiter.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* 已关闭 */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function seedHost(name, tokenHash = `hash-${name}`) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO hosts
         (name, name_key, token_cipher, token_hash, token_hint, created_at, updated_at)
       VALUES (?, ?, 'v1.test', ?, 'abcd', ?, ?)`,
    )
    .run(`R2-T-H-${name}`, `r2-t-h-${name}`, tokenHash, now, now);
  return Number(result.lastInsertRowid);
}

test('id 为 32 位 base62，数据库只存哈希；同主机重新生成使旧链接失效', () => {
  const hostId = seedHost('single');
  const first = createInstallLinkRow({
    hostId,
    tokenHash: 'hash-single',
    baseUrl: 'https://panel.example.com/deck',
    nowMs: 1_000_000,
  });
  assert.match(first.id, /^[A-Za-z0-9]{32}$/);
  assert.equal(first.expiresAtMs, 1_000_000 + INSTALL_LINK_TTL_MS);
  const row = db.prepare('SELECT * FROM host_install_links WHERE host_id = ?').get(hostId);
  assert.equal(row.id_hash, hashInstallLinkId(first.id));
  assert.notEqual(row.id_hash, first.id);
  assert.equal(row.base_url, 'https://panel.example.com/deck');

  const second = createInstallLinkRow({
    hostId,
    tokenHash: 'hash-single',
    baseUrl: 'https://panel.example.com',
    nowMs: 1_000_000,
  });
  assert.equal(redeemInstallLink(first.id, 1_000_001).reason, 'not_found', '重新生成后旧行已删除');
  assert.deepEqual(redeemInstallLink(second.id, 1_000_001), {
    ok: true,
    hostId,
    baseUrl: 'https://panel.example.com',
  });
  assert.equal(redeemInstallLink(second.id, 1_000_002).reason, 'used', '第二次兑换必须失败');
  assert.equal(redeemInstallLink('not-valid', 1_000_002).reason, 'not_found', '格式非法不查库');
});

test('兑换失败原因按 used > expired > token_mismatch 优先且不改变公开语义', () => {
  const usedHost = seedHost('used-priority', 'hash');
  const usedLink = createInstallLinkRow({
    hostId: usedHost,
    tokenHash: 'hash',
    baseUrl: 'https://panel.example.com',
    nowMs: 500_000,
  });
  assert.equal(redeemInstallLink(usedLink.id, 600_000).ok, true);
  db.prepare('UPDATE host_install_links SET expires_ms = 1 WHERE host_id = ?').run(usedHost);
  assert.equal(redeemInstallLink(usedLink.id, 700_000).reason, 'used', 'used 优先于 expired');
  assert.ok(deleteStaleInstallLinks(700_000) >= 1);
  assert.equal(redeemInstallLink(usedLink.id, 700_001).reason, 'not_found', '清理后记 not_found');
});

test('过期、token 轮换与主机删除后兑换失败；未知 id 记 not_found', () => {
  const hostId = seedHost('expire', 'rotated-from');
  const link = createInstallLinkRow({
    hostId,
    tokenHash: 'rotated-from',
    baseUrl: 'https://panel.example.com',
    nowMs: 2_000_000,
  });
  assert.equal(
    redeemInstallLink(link.id, 2_000_000 + INSTALL_LINK_TTL_MS).reason,
    'expired',
    '过期',
  );
  assert.equal(redeemInstallLink('Z'.repeat(32), 2_000_001).reason, 'not_found', '未知 id');

  db.prepare('UPDATE hosts SET token_hash = ? WHERE id = ?').run('rotated-to', hostId);
  assert.equal(redeemInstallLink(link.id, 2_000_001).reason, 'token_mismatch', '轮换后失效');

  db.prepare('UPDATE hosts SET token_hash = ? WHERE id = ?').run('rotated-from', hostId);
  db.prepare('DELETE FROM hosts WHERE id = ?').run(hostId);
  assert.equal(redeemInstallLink(link.id, 2_000_001).reason, 'not_found', '删除主机后失效');
});

test('清理删除所有已用/过期行，保留未用未过期链接（每小时执行，残留最长约 1 小时）', () => {
  db.prepare('DELETE FROM host_install_links').run();
  const hostId = seedHost('cleanup');
  const now = 3_000_000_000;
  const insert = (id, expiresMs, usedMs) =>
    db
      .prepare(
        `INSERT INTO host_install_links
           (id_hash, host_id, token_hash, base_url, created_ms, expires_ms, used_ms)
         VALUES (?, ?, 'h', 'https://panel.example.com', 0, ?, ?)`,
      )
      .run(hashInstallLinkId(id), hostId, expiresMs, usedMs);

  insert('A'.repeat(32), now - 2 * 3600_000, null);
  insert('B'.repeat(32), now - 30 * 60_000, now - 2 * 3600_000);
  insert('C'.repeat(32), now - 30 * 60_000, now - 30 * 60_000);
  insert('D'.repeat(32), now + 30 * 60_000, null);
  assert.equal(deleteStaleInstallLinks(now), 3);
  const remaining = db
    .prepare('SELECT id_hash FROM host_install_links ORDER BY id_hash')
    .all()
    .map((row) => row.id_hash);
  assert.deepEqual(remaining.sort(), [hashInstallLinkId('D'.repeat(32))].sort());

  const result = runHostSampleCleanup(now);
  assert.equal(typeof result.linksDeleted, 'number');
});

test('路径解析只接受 /i/<合法 id>', () => {
  const id = 'aB3'.repeat(8);
  assert.equal(installLinkIdFromPath(`/i/${id}`), id);
  assert.equal(installLinkIdFromPath(`/i/${id}/extra`), null);
  assert.equal(installLinkIdFromPath('/i/short'), null);
  assert.equal(installLinkIdFromPath('/deck/i/' + id), null);
  assert.equal(installLinkIdFromPath(''), null);
});

test('固定窗口限流：窗口重置、Retry-After、容量上限与 O(1) 淘汰', () => {
  const limiter = createFixedWindowLimiter({ limit: 2, windowMs: 1000, maxEntries: 3 });
  assert.deepEqual(limiter.consume('a', 0), { allowed: true, remaining: 1 });
  assert.deepEqual(limiter.consume('a', 100), { allowed: true, remaining: 0 });
  const blocked = limiter.consume('a', 500);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSec, 1);
  assert.deepEqual(limiter.consume('a', 1000), { allowed: true, remaining: 1 });

  for (const ip of ['b', 'c', 'd', 'e']) limiter.consume(ip, 1000);
  assert.ok(limiter.entryCount() <= 3, '容量上限必须生效');
  assert.equal(limiter.consume('a', 2000).allowed, true);
  limiter.reset();
  assert.equal(limiter.entryCount(), 0);
});
