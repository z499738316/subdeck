import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 模块位置按存在性探测（infra 优先）：S4-5b 把 crypto.js 归位 src/infra/ 后本文件无需再改。
const CRYPTO_MODULE = [
  path.join(root, 'src', 'infra', 'crypto.js'),
  path.join(root, 'src', 'crypto.js'),
].find((p) => fs.existsSync(p));

/**
 * 在独立子进程里加载 crypto 模块并执行 body，避免模块级 secret 缓存污染用例。
 * body 是 (m, args) => result 的函数，在子进程内经 Function#toString 求值（不能闭包外层变量）；
 * 额外参数经 argv 以 JSON 传入。测试主进程永不 import crypto 模块。
 */
function runCrypto(dataDir, body, args = []) {
  const script = `
    const m = await import(process.argv[1]);
    const args = JSON.parse(process.argv[2]);
    try {
      const result = await (${body})(m, args);
      process.stdout.write(JSON.stringify({ ok: true, ...result }));
    } catch (err) {
      process.stdout.write(
        JSON.stringify({ ok: false, code: err?.code ?? null, syscall: err?.syscall ?? null, message: err.message })
      );
    }
  `;
  const result = spawnSync(
    process.execPath,
    ['--no-warnings', '--input-type=module', '-e', script, CRYPTO_MODULE, JSON.stringify(args)],
    {
      cwd: root,
      env: { ...process.env, DATA_DIR: dataDir },
      encoding: 'utf8',
      timeout: 20_000,
    },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

/** 既有用例入口薄封装：仅取密钥长度，输出形状与历史版本一致。 */
function runGetSecretKey(dataDir) {
  return runCrypto(dataDir, (m) => {
    const key = m.getSecretKey();
    return { length: key.length };
  });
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

test('secret.key 长度异常且库内有密文时：服务启动即失败，而不是首次加密才报错', () => {
  const dataDir = tempDir();
  try {
    // 3.0 平台口径：空库无密文不要求 key；有密文时缺 key/长度异常必须早于监听失败。
    const { db } = initDb({ dataDir });
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('ai_api_key', 'v1.aaaa.bbbb.cccc')",
    ).run();
    db.close();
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
    const output = `${result.stdout}${result.stderr}`;
    assert.match(output, /3\.0 数据库初始化失败/);
    assert.match(output, /SECRET_KEY_INVALID/);
    assert.equal(fs.readFileSync(path.join(dataDir, 'secret.key')).length, 16, '不得覆盖原 key');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('secret.key 已有 32 字节时复用，mtime/inode/大小/权限保持不变', () => {
  const dataDir = tempDir();
  try {
    const file = path.join(dataDir, 'secret.key');
    const original = Buffer.alloc(32, 0x42);
    fs.writeFileSync(file, original);
    const before = fs.statSync(file);
    const output = runCrypto(dataDir, (m) => ({ hex: m.getSecretKey().toString('hex') }));
    assert.equal(output.ok, true, output.message);
    assert.equal(output.hex, original.toString('hex'));
    assert.deepEqual(fs.readFileSync(file), original);
    const after = fs.statSync(file);
    assert.equal(after.mtimeMs, before.mtimeMs, '读路径不得触碰文件（mtime 未变即无任何写入）');
    assert.equal(after.ino, before.ino, '不得删除重建');
    assert.equal(after.size, 32);
    assert.equal(after.mode, before.mode);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('secret.key 是目录时读错误 EISDIR 原样抛出，不当作缺失生成新密钥', () => {
  const dataDir = tempDir();
  try {
    fs.mkdirSync(path.join(dataDir, 'secret.key'));
    const output = runCrypto(dataDir, (m) => ({ hex: m.getSecretKey().toString('hex') }));
    assert.equal(output.ok, false);
    assert.equal(output.code, 'EISDIR', '系统读错误必须原样抛出');
    assert.equal(output.syscall, 'read', '错误应来自读路径，而非后续生成/写入路径');
    assert.doesNotMatch(output.message, /长度异常/);
    assert.deepEqual(fs.readdirSync(dataDir), ['secret.key'], '不得生成新密钥文件');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('同进程内 getSecretKey 缓存生效：改写 secret.key 后仍返回首次密钥', () => {
  const dataDir = tempDir();
  try {
    const file = path.join(dataDir, 'secret.key');
    const original = Buffer.alloc(32, 0x42);
    fs.writeFileSync(file, original);
    const before = fs.statSync(file);
    const output = runCrypto(dataDir, async (m) => {
      const first = m.getSecretKey();
      const fsMod = await import('node:fs');
      fsMod.writeFileSync(process.env.DATA_DIR + '/secret.key', Buffer.alloc(32, 0x99));
      const second = m.getSecretKey();
      return { first: first.toString('hex'), second: second.toString('hex') };
    });
    assert.equal(output.ok, true, output.message);
    assert.equal(output.first, original.toString('hex'));
    assert.equal(output.second, output.first, '第二次调用应命中模块级缓存而非重读文件');
    assert.deepEqual(fs.readFileSync(file), Buffer.alloc(32, 0x99), '缓存命中时不得读回也不得回写');
    assert.equal(fs.statSync(file).ino, before.ino, '不得删除重建');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('同进程内 getSecretKey 缓存生效：删除 secret.key 后仍返回首次密钥且不重建', () => {
  const dataDir = tempDir();
  try {
    const file = path.join(dataDir, 'secret.key');
    const original = Buffer.alloc(32, 0x42);
    fs.writeFileSync(file, original);
    const output = runCrypto(dataDir, async (m) => {
      const first = m.getSecretKey();
      const fsMod = await import('node:fs');
      fsMod.rmSync(process.env.DATA_DIR + '/secret.key');
      const second = m.getSecretKey();
      return { first: first.toString('hex'), second: second.toString('hex') };
    });
    assert.equal(output.ok, true, output.message);
    assert.equal(output.first, original.toString('hex'));
    assert.equal(output.second, output.first);
    assert.equal(fs.existsSync(file), false, '缓存命中不得触发 ENOENT 重新生成');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('encryptSecret/decryptSecret 往返还原，v1 四段格式且同一明文两次加密密文不同', () => {
  const dataDir = tempDir();
  try {
    const output = runCrypto(dataDir, (m) => {
      const samples = ['sk-test-plain-123', '中文密钥内容示例', 'x'.repeat(300)];
      const rounds = samples.map((plain) => {
        const payload = m.encryptSecret(plain);
        return { payload, back: m.decryptSecret(payload), plain };
      });
      return { rounds, first: m.encryptSecret(samples[0]), second: m.encryptSecret(samples[0]) };
    });
    assert.equal(output.ok, true, output.message);
    for (const { payload, back, plain } of output.rounds) {
      const parts = payload.split('.');
      assert.equal(parts.length, 4, 'payload 应为 v1.<iv>.<tag>.<data> 四段');
      assert.equal(parts[0], 'v1');
      assert.equal(back, plain, '往返应还原原文');
    }
    assert.notEqual(output.first, output.second, 'IV 随机：同一明文两次加密密文应不同');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('密文绑定本地密钥：换一个 DATA_DIR 解密返回 null', () => {
  const dirA = tempDir();
  const dirB = tempDir();
  try {
    const enc = runCrypto(dirA, (m) => ({ payload: m.encryptSecret('sk-cross-key-check') }));
    assert.equal(enc.ok, true, enc.message);
    const dec = runCrypto(dirB, (m, args) => ({ back: m.decryptSecret(args[0]) }), [enc.payload]);
    assert.equal(dec.ok, true, dec.message);
    assert.equal(dec.back, null, 'GCM 认证失败应返回 null 而非抛错');
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('decryptSecret 对非法输入返回 null 而不是抛错', () => {
  const dataDir = tempDir();
  try {
    const output = runCrypto(dataDir, (m) => {
      const parts = m.encryptSecret('sk-tamper-target').split('.');
      const flipFirst = (s) => (s[0] === 'A' ? 'B' + s.slice(1) : 'A' + s.slice(1));
      const join = (segments) => segments.join('.');
      return {
        results: {
          v2Prefix: m.decryptSecret('v2.aaaa.bbbb.cccc'),
          bareV1: m.decryptSecret('v1'),
          oneSegment: m.decryptSecret('v1.xxx'),
          twoSegments: m.decryptSecret('v1.xxx.yyy'),
          tamperedTag: m.decryptSecret(join([parts[0], parts[1], flipFirst(parts[2]), parts[3]])),
          tamperedData: m.decryptSecret(join([parts[0], parts[1], parts[2], flipFirst(parts[3])])),
          nullInput: m.decryptSecret(null),
          emptyInput: m.decryptSecret(''),
        },
      };
    });
    assert.equal(output.ok, true, output.message);
    for (const [name, value] of Object.entries(output.results)) {
      assert.equal(value, null, `${name} 应返回 null`);
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
