import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 在独立进程里加载 crypto.js，避免模块级 secret 缓存污染用例。 */
function runGetSecretKey(dataDir) {
  const script = `
    const { getSecretKey } = await import('./src/crypto.js');
    try {
      const key = getSecretKey();
      process.stdout.write(JSON.stringify({ ok: true, length: key.length }));
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, message: err.message }));
    }
  `;
  const result = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dataDir },
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-secret-key-'));
}

test('secret.key 缺失时生成 32 字节密钥，权限 0600', () => {
  const dataDir = tempDir();
  try {
    const output = runGetSecretKey(dataDir);
    assert.equal(output.ok, true, output.message);
    assert.equal(output.length, 32);
    const file = path.join(dataDir, 'secret.key');
    const stored = fs.readFileSync(file);
    assert.equal(stored.length, 32);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('secret.key 长度异常时拒绝启动且不覆盖原文件', () => {
  const dataDir = tempDir();
  try {
    const file = path.join(dataDir, 'secret.key');
    const broken = Buffer.alloc(16, 0x7a);
    fs.writeFileSync(file, broken);
    const output = runGetSecretKey(dataDir);
    assert.equal(output.ok, false);
    assert.match(output.message, /长度异常/);
    assert.match(output.message, /16 字节/);
    assert.deepEqual(fs.readFileSync(file), broken, '不得静默覆盖异常密钥文件');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('secret.key 已有 32 字节时复用，不重新生成', () => {
  const dataDir = tempDir();
  try {
    const file = path.join(dataDir, 'secret.key');
    const original = Buffer.alloc(32, 0x42);
    fs.writeFileSync(file, original);
    const output = runGetSecretKey(dataDir);
    assert.equal(output.ok, true, output.message);
    assert.equal(output.length, 32);
    assert.deepEqual(fs.readFileSync(file), original);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('secret.key 长度异常时服务启动即失败，而不是首次加密时才报错', () => {
  const dataDir = tempDir();
  try {
    fs.writeFileSync(path.join(dataDir, 'secret.key'), Buffer.alloc(16, 0x7a));
    const result = spawnSync(process.execPath, ['--no-warnings', 'server.js'], {
      cwd: root,
      env: {
        ...process.env,
        DATA_DIR: dataDir,
        PORT: '0',
        HOST: '127.0.0.1',
        ADMIN_PASSWORD: '',
        SUBSTORE_EMBEDDED: 'false',
      },
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(`${result.stdout}${result.stderr}`, /本地密钥校验失败/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
