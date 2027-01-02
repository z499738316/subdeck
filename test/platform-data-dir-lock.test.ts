/*
 * 数据目录生命周期锁：跨进程互斥、释放归属校验、同主机陈旧锁清理、
 * 跨主机残留锁 fail-closed。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DATA_DIR_LOCK_FILE, acquireDataDirLock } from '../src/platform/data-dir-lock.js';
import { initDb } from '../src/platform/db.js';
import { PlatformError } from '../src/platform/errors.js';

function makeDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-dirlock-'));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function isBusy(err: unknown): boolean {
  return err instanceof PlatformError && err.code === 'DATA_DIR_BUSY';
}

test('数据目录锁：互斥获取、释放后可重新获取，锁文件 0600', (t) => {
  const dir = makeDir(t);
  const lockPath = path.join(dir, DATA_DIR_LOCK_FILE);
  const lock = acquireDataDirLock(dir, { role: 'service' });
  assert.equal(fs.existsSync(lockPath), true);
  assert.equal(fs.statSync(lockPath).mode & 0o777, 0o600);
  assert.throws(() => acquireDataDirLock(dir, { role: 'restore' }), isBusy);
  assert.throws(() => acquireDataDirLock(dir, { role: 'service' }), isBusy);
  lock.release();
  assert.equal(fs.existsSync(lockPath), false, '释放后移除锁文件');
  const again = acquireDataDirLock(dir, { role: 'restore' });
  assert.equal(again.role, 'restore');
  again.release();
  assert.equal(fs.existsSync(lockPath), false);
});

test('数据目录锁：同主机已退出进程的陈旧锁可清理；跨主机残留锁一律拒绝接管', (t) => {
  const dir = makeDir(t);
  const lockPath = path.join(dir, DATA_DIR_LOCK_FILE);
  fs.writeFileSync(
    lockPath,
    JSON.stringify({
      token: 'stale-token',
      pid: 2_147_483_647,
      hostname: os.hostname(),
      role: 'restore',
    }),
    { mode: 0o600 },
  );
  const recovered = acquireDataDirLock(dir, { role: 'restore' });
  assert.equal(recovered.role, 'restore');
  recovered.release();

  const crossHost = JSON.stringify({
    token: 'other-container',
    pid: 123,
    hostname: 'another-container-host',
    role: 'service',
  });
  fs.writeFileSync(lockPath, crossHost, { mode: 0o600 });
  assert.throws(
    () => acquireDataDirLock(dir, { role: 'restore' }),
    isBusy,
    '跨主机残留锁存在时恢复必须 fail-closed',
  );
  assert.throws(
    () => acquireDataDirLock(dir, { role: 'service' }),
    isBusy,
    '跨主机残留锁不得被服务自动接管',
  );
  assert.equal(fs.readFileSync(lockPath, 'utf8'), crossHost, '拒绝时不得移除跨主机锁文件');
});

test('数据目录锁：同主机 PID 被复用的残留锁按陈旧清理（容器重启场景）', (t) => {
  const dir = makeDir(t);
  const lockPath = path.join(dir, DATA_DIR_LOCK_FILE);
  fs.writeFileSync(
    lockPath,
    JSON.stringify({
      token: 'previous-incarnation',
      pid: process.pid,
      hostname: os.hostname(),
      role: 'service',
    }),
    { mode: 0o600 },
  );
  const service = acquireDataDirLock(dir, { role: 'service' });
  assert.equal(service.role, 'service', '上次进程退出后同 PID 残留的服务锁必须可被清理');
  service.release();

  fs.writeFileSync(
    lockPath,
    JSON.stringify({
      token: 'previous-restore',
      pid: process.pid,
      hostname: os.hostname(),
      role: 'restore',
    }),
    { mode: 0o600 },
  );
  const restore = acquireDataDirLock(dir, { role: 'restore' });
  assert.equal(restore.role, 'restore', '同 PID 残留的恢复锁同样按陈旧清理');
  restore.release();
  assert.equal(fs.existsSync(lockPath), false);
});

test('数据目录锁：释放只移除本进程持有的锁，不误删被替换的新持有者', (t) => {
  const dir = makeDir(t);
  const lockPath = path.join(dir, DATA_DIR_LOCK_FILE);
  const first = acquireDataDirLock(dir, { role: 'service' });
  const replacement = JSON.stringify({
    token: 'other-holder',
    pid: process.pid,
    hostname: os.hostname(),
    role: 'service',
  });
  fs.writeFileSync(lockPath, replacement, { mode: 0o600 });
  first.release();
  assert.equal(fs.readFileSync(lockPath, 'utf8'), replacement, '释放不得删除其他持有者的锁');
});

test('数据目录锁：损坏/未知锁文件 fail-closed 不误清', (t) => {
  const dir = makeDir(t);
  const lockPath = path.join(dir, DATA_DIR_LOCK_FILE);
  fs.writeFileSync(lockPath, '{broken', { mode: 0o600 });
  assert.throws(() => acquireDataDirLock(dir, { role: 'restore' }), isBusy);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), '{broken', '未知锁文件保持原样');
});

test('initDb holdLifecycleLock：持锁期间恢复拒绝；正常释放与初始化失败都会移除锁', (t) => {
  const dir = makeDir(t);
  const lockPath = path.join(dir, DATA_DIR_LOCK_FILE);
  const result = initDb({ dataDir: dir, holdLifecycleLock: true, busyTimeoutMs: 1000 });
  try {
    assert.equal(fs.existsSync(lockPath), true, '服务初始化后应持有生命周期锁');
    assert.throws(() => acquireDataDirLock(dir, { role: 'restore' }), isBusy);
  } finally {
    result.db.close();
    result.lifecycleLock?.release();
  }
  assert.equal(fs.existsSync(lockPath), false, '释放后移除锁文件');

  const held = acquireDataDirLock(dir, { role: 'service' });
  try {
    assert.throws(
      () =>
        initDb({
          dataDir: dir,
          holdLifecycleLock: true,
          lifecycleLockRole: 'migrate',
          busyTimeoutMs: 1000,
        }),
      isBusy,
      'db-migrate 角色同样受生命周期锁互斥',
    );
  } finally {
    held.release();
  }

  const failedDir = makeDir(t);
  assert.throws(() =>
    initDb({
      dataDir: failedDir,
      migrationsDir: path.join(failedDir, 'missing-migrations'),
      holdLifecycleLock: true,
    }),
  );
  assert.equal(
    fs.existsSync(path.join(failedDir, DATA_DIR_LOCK_FILE)),
    false,
    '初始化失败必须释放锁',
  );
});
