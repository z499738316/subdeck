import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 采集器产物检查。产物由 `node scripts/build-agent.mjs` 生成且不入 git；
 * 未构建时显式 skip，保留独立构建证据，不伪造通过。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const artifactDir = path.join(root, 'public', 'agent', version);
const expectedFiles = ['SHA256SUMS', 'install.sh', 'linux-amd64', 'linux-arm64'];

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function fileOutput(file) {
  try {
    return execFileSync('file', ['-b', file], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function readManifest(dir) {
  const lines = fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').split('\n').filter(Boolean);
  const entries = new Map();
  for (const line of lines) {
    const match = /^([0-9a-f]{64}) {2}(install\.sh|linux-amd64|linux-arm64)$/.exec(line);
    assert.ok(match, `清单行格式非法：${line}`);
    assert.equal(entries.has(match[2]), false, `清单重复条目：${match[2]}`);
    entries.set(match[2], match[1]);
  }
  return entries;
}

function assertElf(file, machine) {
  const data = fs.readFileSync(file);
  assert.ok(data.length > 1024 * 100, `${path.basename(file)} 过小`);
  assert.deepEqual([...data.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], '不是 ELF');
  assert.equal(data[4], 2, '不是 64 位 ELF');
  const type = data.readUInt16LE(16);
  const target = data.readUInt16LE(18);
  assert.equal(type, 2, '不是可执行 ELF');
  assert.equal(target, machine, 'ELF machine 与架构不符');
  const description = fileOutput(file);
  if (description) {
    assert.match(description, /ELF 64-bit/);
    assert.match(description, /statically linked|static-pie linked|not a dynamic executable/);
  }
}

test('采集器产物：恰好四个文件、静态二进制与哈希清单', (t) => {
  if (!fs.existsSync(artifactDir)) {
    t.skip('需先运行 npm run build:agent 生成 public/agent/<version>/');
    return;
  }
  const files = fs.readdirSync(artifactDir).sort();
  assert.deepEqual(files, expectedFiles, '产物文件集合不符');

  const amd64 = path.join(artifactDir, 'linux-amd64');
  const arm64 = path.join(artifactDir, 'linux-arm64');
  assertElf(amd64, 0x3e);
  assertElf(arm64, 0xb7);

  for (const name of ['linux-amd64', 'linux-arm64', 'install.sh']) {
    assert.equal(fs.statSync(path.join(artifactDir, name)).mode & 0o777, 0o755, `${name} 权限`);
  }
  assert.equal(fs.statSync(path.join(artifactDir, 'SHA256SUMS')).mode & 0o777, 0o644);

  const entries = readManifest(artifactDir);
  assert.deepEqual([...entries.keys()].sort(), ['install.sh', 'linux-amd64', 'linux-arm64']);
  for (const name of ['install.sh', 'linux-amd64', 'linux-arm64']) {
    assert.equal(entries.get(name), sha256(path.join(artifactDir, name)), `${name} 哈希`);
  }
  assert.equal(
    sha256(path.join(artifactDir, 'install.sh')),
    sha256(path.join(root, 'agent', 'install.sh')),
    '产物中的 install.sh 与源码不一致（需重新构建）',
  );
  for (const name of ['linux-amd64', 'linux-arm64']) {
    const data = fs.readFileSync(path.join(artifactDir, name));
    assert.ok(data.includes(Buffer.from(version)), `${name} 缺少注入版本 ${version}`);
  }

  if (process.platform === 'linux' && process.arch === 'x64') {
    const output = execFileSync(amd64, ['--version'], { encoding: 'utf8' }).trim();
    assert.equal(output, version, '--version 未注入 package.json 版本');
  }

  const check = spawnSync('sha256sum', ['-c', 'SHA256SUMS'], {
    cwd: artifactDir,
    encoding: 'utf8',
  });
  if (check.error) {
    t.diagnostic('缺少 sha256sum，跳过 sha256sum -c');
  } else {
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /install\.sh: OK/);
    assert.match(check.stdout, /linux-amd64: OK/);
    assert.match(check.stdout, /linux-arm64: OK/);
  }
});

test('采集器产物不包含 token、本机路径或用户名', (t) => {
  if (!fs.existsSync(artifactDir)) {
    t.skip('需先运行 npm run build:agent 生成 public/agent/<version>/');
    return;
  }
  const home = os.homedir();
  const localPaths = [root, home && home !== '/' ? `${home}${path.sep}` : ''].filter(Boolean);
  const user = os.userInfo().username;
  for (const name of expectedFiles) {
    const file = path.join(artifactDir, name);
    const buffer = fs.readFileSync(file);
    if (name !== 'install.sh') {
      assert.equal(buffer.includes(Buffer.from('hk_')), false, `${name} 含 token 前缀`);
    }
    assert.doesNotMatch(buffer.toString('latin1'), /hk_[A-Za-z0-9]{32,}/, `${name} 含完整 token`);
    for (const value of localPaths) {
      assert.equal(buffer.includes(Buffer.from(value)), false, `${name} 含本机路径 ${value}`);
    }
    if (user !== 'root') {
      assert.equal(buffer.includes(Buffer.from(user)), false, `${name} 含用户名 ${user}`);
    }
  }
});
