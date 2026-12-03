import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 主机采集器安装脚本的静态安全断言 + 沙箱可执行失败路径。
 * 不触碰系统 /usr/local、/etc：所有用例都在下载/写入前拒绝。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'agent', 'install.sh');
const validToken = `hk_${'a'.repeat(32)}`;

function makeSandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-install-test-'));
  const shimDir = path.join(dir, 'shim');
  const tmpDir = path.join(dir, 'tmp');
  fs.mkdirSync(shimDir);
  fs.mkdirSync(tmpDir);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, shimDir, tmpDir };
}

function commandPath(name) {
  return spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout?.trim() || '';
}

function writeShim(shimDir, name, body) {
  const file = path.join(shimDir, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

function runInstall(sandbox, { input, env = {}, args = [], scriptPath = script }) {
  return spawnSync('/bin/sh', [scriptPath, ...args], {
    input,
    encoding: 'utf8',
    timeout: 30000,
    env: {
      ...process.env,
      PATH: `${sandbox.shimDir}:${process.env.PATH}`,
      TMPDIR: sandbox.tmpDir,
      SUBDECK_AGENT_BASE_URL: 'https://subdeck.example.invalid/deck',
      SUBDECK_AGENT_VERSION: '2.7.4',
      ...env,
    },
  });
}

function assertRejectedWithoutWrites(sandbox, result, pattern) {
  assert.notEqual(result.status, 0, `expected non-zero exit, stdout=${result.stdout}`);
  assert.match(result.stderr, pattern);
  assert.deepEqual(fs.readdirSync(sandbox.tmpDir), [], '失败路径不得留下临时文件');
}

test('install.sh 通过 POSIX sh 语法检查', () => {
  const result = spawnSync('sh', ['-n', script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('install.sh 不含被禁止的危险写法', () => {
  const source = fs.readFileSync(script, 'utf8');
  const forbidden = [
    [/\beval\b/, 'eval'],
    [/\bsource\s+\/etc\/os-release/, 'source /etc/os-release'],
    [/\|\s*(?:sh|bash)\b/, 'pipe to shell'],
    [/curl[^\n]*\s-k(?:\s|$)/, 'curl -k'],
    [/--no-check-certificate/, 'no-check-certificate'],
    [/\b(?:apt-get|apt|yum|dnf|opkg|apk|zypper)\b/, 'package manager'],
    [/(^|\n)\s*set\s+-[a-z]*x/, 'set -x'],
    [/\bhk_[A-Za-z0-9]{32,}\b/, 'literal token'],
  ];
  for (const [pattern, label] of forbidden) {
    assert.doesNotMatch(source, pattern, `不应出现：${label}`);
  }
});

test('install.sh 包含关键安全与调度约束', () => {
  const source = fs.readFileSync(script, 'utf8');
  for (const expected of [
    'set -eu',
    'umask 077',
    'mktemp -d',
    'trap ',
    'sha256sum',
    'openssl',
    'openssl dgst -sha256 -r',
    '--uninstall',
    'OnBootSec=30s',
    'OnUnitActiveSec=60s',
    '--once',
    '--loop',
    '/etc/cron.d/',
    '# subdeck-agent',
    'subdeck-agent-install.',
  ]) {
    assert.ok(source.includes(expected), `缺少：${expected}`);
  }
  assert.match(source, /hk_\*\)/, 'token 只按前缀与字符集校验');
});

test('不支持的架构在下载/写入前拒绝', (t) => {
  const sandbox = makeSandbox(t);
  writeShim(
    sandbox.shimDir,
    'uname',
    'case "$1" in -s) echo Linux ;; -m) echo armv7l ;; *) echo Linux ;; esac',
  );
  const result = runInstall(sandbox, { input: validToken });
  assertRejectedWithoutWrites(sandbox, result, /架构/);
});

test('非 Linux 系统在下载/写入前拒绝', (t) => {
  const sandbox = makeSandbox(t);
  writeShim(
    sandbox.shimDir,
    'uname',
    'case "$1" in -s) echo Darwin ;; -m) echo x86_64 ;; *) echo Darwin ;; esac',
  );
  const result = runInstall(sandbox, { input: validToken });
  assertRejectedWithoutWrites(sandbox, result, /Linux/);
});

test('非法 token 按字面拒绝，不执行且不留文件', (t) => {
  const sandbox = makeSandbox(t);
  const cases = [
    `hk_${'a'.repeat(31)}`,
    `hk_${'a'.repeat(31)}$`,
    `hk_$(touch ${sandbox.dir}/pwned)${'a'.repeat(32)}`,
    `Bearer hk_${'a'.repeat(32)}`,
  ];
  for (const token of cases) {
    const result = runInstall(sandbox, { input: token });
    assertRejectedWithoutWrites(sandbox, result, /token/);
  }
  assert.equal(fs.existsSync(path.join(sandbox.dir, 'pwned')), false, '不得执行 token 内容');
});

test('非法基地址/版本/探测目标在下载/写入前拒绝', (t) => {
  const sandbox = makeSandbox(t);
  const cases = [
    { env: { SUBDECK_AGENT_BASE_URL: 'ftp://example.com' }, pattern: /http/ },
    { env: { SUBDECK_AGENT_BASE_URL: 'https://example.com/deck;id' }, pattern: /非法字符/ },
    { env: { SUBDECK_AGENT_BASE_URL: 'https://user@example.com/deck' }, pattern: /用户信息/ },
    { env: { SUBDECK_AGENT_BASE_URL: 'https://example.com/../etc' }, pattern: /非法路径/ },
    { env: { SUBDECK_AGENT_VERSION: '2.7' }, pattern: /x\.y\.z/ },
    { env: { SUBDECK_AGENT_PING_TARGET: 'https://1.1.1.1' }, pattern: /URL/ },
    { env: { SUBDECK_AGENT_PING_TARGET: '1.2.3.4:80' }, pattern: /端口|格式/ },
    { env: { SUBDECK_AGENT_PING_TARGET: '1.1.1.1/../../x' }, pattern: /非法字符/ },
  ];
  for (const testCase of cases) {
    const result = runInstall(sandbox, { input: validToken, env: testCase.env });
    assertRejectedWithoutWrites(sandbox, result, testCase.pattern);
  }
});

test('缺少下载工具/校验工具在写入前拒绝', (t) => {
  const osRelease = fs.existsSync('/etc/os-release')
    ? fs.readFileSync('/etc/os-release', 'utf8')
    : '';
  const hostId = /^ID="?(?:debian|ubuntu|centos)"?$/m.test(osRelease);
  if (!hostId || !fs.existsSync('/run/systemd/system')) {
    t.skip('需要 Debian/Ubuntu/CentOS systemd 宿主以走完系统识别');
    return;
  }
  const sandbox = makeSandbox(t);
  const idPath = commandPath('id');
  const trPath = commandPath('tr');
  const curlPath = commandPath('curl');
  if (!idPath || !trPath || !curlPath) {
    t.skip('宿主缺少 id/tr/curl，无法构造 PATH 沙箱');
    return;
  }
  writeShim(
    sandbox.shimDir,
    'uname',
    'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac',
  );
  writeShim(sandbox.shimDir, 'systemctl', 'exit 0');
  fs.symlinkSync(idPath, path.join(sandbox.shimDir, 'id'));
  fs.symlinkSync(trPath, path.join(sandbox.shimDir, 'tr'));

  const noDownload = runInstall(sandbox, {
    input: validToken,
    env: { PATH: sandbox.shimDir },
  });
  assertRejectedWithoutWrites(sandbox, noDownload, /下载工具/);

  fs.symlinkSync(curlPath, path.join(sandbox.shimDir, 'curl'));
  const noHash = runInstall(sandbox, {
    input: validToken,
    env: { PATH: sandbox.shimDir },
  });
  assertRejectedWithoutWrites(sandbox, noHash, /sha256sum|openssl/);
});

test('非 root 且无 sudo 在写入前拒绝', (t) => {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
    t.skip('需要 root 以便降权到 nobody 模拟非 root');
    return;
  }
  const info = spawnSync('id', ['-u', 'nobody'], { encoding: 'utf8' });
  if (info.status !== 0) {
    t.skip('缺少 nobody 用户');
    return;
  }
  const setprivPath = spawnSync('sh', ['-c', 'command -v setpriv'], {
    encoding: 'utf8',
  }).stdout?.trim();
  if (!setprivPath) {
    t.skip('缺少 setpriv，无法安全降权');
    return;
  }
  const sandbox = makeSandbox(t);
  fs.chmodSync(sandbox.dir, 0o755);
  fs.chmodSync(sandbox.tmpDir, 0o777);
  const minimalBin = path.join(sandbox.dir, 'minimal-bin');
  fs.mkdirSync(minimalBin);
  fs.chmodSync(minimalBin, 0o755);
  fs.symlinkSync('/usr/bin/id', path.join(minimalBin, 'id'));
  const copy = path.join(sandbox.dir, 'install.sh');
  fs.copyFileSync(script, copy);
  fs.chmodSync(copy, 0o644);
  const result = spawnSync(
    setprivPath,
    ['--reuid=65534', '--regid=65534', '--clear-groups', '/bin/sh', copy],
    {
      input: validToken,
      encoding: 'utf8',
      timeout: 30000,
      env: {
        PATH: minimalBin,
        TMPDIR: sandbox.tmpDir,
        SUBDECK_AGENT_BASE_URL: 'https://subdeck.example.invalid/deck',
        SUBDECK_AGENT_VERSION: '2.7.4',
      },
    },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /root|sudo/);
  assert.deepEqual(fs.readdirSync(sandbox.tmpDir), []);
});
