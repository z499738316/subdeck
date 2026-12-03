/*
 * 离线包安装脚本模式（2.8.1）：
 * - 同目录存在 SHA256SUMS 与当前架构产物时，按 uname -m 选 amd64/arm64 并本地校验，
 *   不请求网络、不要求 curl/wget；
 * - 安装脚本自身、所选二进制与清单任一被篡改/缺失都在写入前非零退出；
 * - 不支持架构在检测前拒绝；--uninstall 不需要网络与 token。
 * 所有用例在写入 /usr/local、/etc、/run 前失败，不触碰宿主安装。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const installScript = path.join(root, 'agent', 'install.sh');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const token = `hk_${'a'.repeat(32)}`;
const INSTALL_PATHS = [
  '/usr/local/lib/subdeck-agent',
  '/etc/subdeck-agent',
  '/etc/systemd/system/subdeck-agent.service',
  '/etc/systemd/system/subdeck-agent.timer',
  '/etc/init.d/subdeck-agent',
  '/etc/cron.d/subdeck-agent',
  '/run/subdeck-agent.lock',
];

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function makeSandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-offline-test-'));
  const bin = path.join(dir, 'bin');
  const tmp = path.join(dir, 'tmp');
  const pkg = path.join(dir, 'pkg');
  fs.mkdirSync(bin);
  fs.mkdirSync(tmp);
  fs.mkdirSync(pkg);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, bin, tmp, pkg };
}

function writeExecutable(file, body) {
  fs.writeFileSync(file, body, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

function shim(bin, name, body) {
  writeExecutable(path.join(bin, name), `#!/bin/sh\n${body}\n`);
}

function linkTool(bin, name) {
  const found = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
  if (!found) return false;
  fs.symlinkSync(found, path.join(bin, name));
  return true;
}

function baseEnv(sandbox) {
  return {
    PATH: sandbox.bin,
    TMPDIR: sandbox.tmp,
    SUBDECK_AGENT_BASE_URL: 'https://subdeck.example.invalid/deck',
    SUBDECK_AGENT_VERSION: version,
    SUBDECK_AGENT_PING_TARGET: '223.5.5.5',
  };
}

/** 生成一个完整离线包目录；返回文件路径。 */
function makePackage(sandbox, { arch = 'x86_64' } = {}) {
  const amd64 = path.join(sandbox.pkg, 'linux-amd64');
  const arm64 = path.join(sandbox.pkg, 'linux-arm64');
  writeExecutable(amd64, `#!/bin/sh\necho ${version}\n`);
  writeExecutable(arm64, `#!/bin/sh\necho ${version}\n`);
  const script = path.join(sandbox.pkg, 'install.sh');
  fs.copyFileSync(installScript, script);
  const sums = [
    `${sha256(script)}  install.sh`,
    `${sha256(amd64)}  linux-amd64`,
    `${sha256(arm64)}  linux-arm64`,
  ].join('\n');
  fs.writeFileSync(path.join(sandbox.pkg, 'SHA256SUMS'), `${sums}\n`);
  return { script, amd64, arm64, arch };
}

function prepareTools(sandbox, machine = 'x86_64') {
  shim(
    sandbox.bin,
    'uname',
    `case "$1" in -s) echo Linux ;; -m) echo ${machine} ;; *) echo Linux ;; esac`,
  );
  shim(sandbox.bin, 'systemctl', 'exit 0');
  for (const name of [
    'id',
    'tr',
    'sha256sum',
    'dirname',
    'pwd',
    'rm',
    'mkdir',
    'chmod',
    'cp',
    'mv',
    'cat',
    'grep',
    'awk',
    'sed',
    'basename',
    'mktemp',
    'rmdir',
  ]) {
    if (!linkTool(sandbox.bin, name)) throw new Error(`缺少宿主工具 ${name}`);
  }
}

function runScript(sandbox, script, { input = token, args = [], env = {} } = {}) {
  return spawnSync('/bin/sh', [script, ...args], {
    input,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...baseEnv(sandbox), ...env },
  });
}

test('离线包完整时按 uname -m 选择 amd64/arm64 并在篡改哈希后失败（不联网、无 curl）', (t) => {
  for (const [machine, arch] of [
    ['x86_64', 'linux-amd64'],
    ['aarch64', 'linux-arm64'],
  ]) {
    const sandbox = makeSandbox(t);
    prepareTools(sandbox, machine);
    const pkg = makePackage(sandbox);
    // 篡改所选二进制：必须在写入前失败，且错误信息给出所选架构。
    fs.appendFileSync(pkg[arch === 'linux-amd64' ? 'amd64' : 'arm64'], '\n#tampered\n');
    const curlLog = path.join(sandbox.dir, 'curl.log');
    shim(sandbox.bin, 'curl', `echo curl-called >> ${curlLog}; exit 99`);
    const result = runScript(sandbox, pkg.script);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(`采集器二进制校验失败（${arch}）`));
    assert.equal(fs.existsSync(curlLog), false, '离线模式不得调用 curl');
    assert.deepEqual(fs.readdirSync(sandbox.tmp), [], '失败路径不得留下临时文件');
  }
});

test('离线包 install.sh 自身被篡改时校验失败', (t) => {
  const sandbox = makeSandbox(t);
  prepareTools(sandbox);
  const pkg = makePackage(sandbox);
  fs.appendFileSync(pkg.script, '\n# tampered installer\n');
  const result = runScript(sandbox, pkg.script);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /安装脚本校验失败/);
});

test('清单缺少所选架构条目时在校验阶段失败', (t) => {
  const sandbox = makeSandbox(t);
  prepareTools(sandbox);
  const pkg = makePackage(sandbox);
  const sums = fs
    .readFileSync(path.join(sandbox.pkg, 'SHA256SUMS'), 'utf8')
    .split('\n')
    .filter((line) => !line.includes('linux-amd64'))
    .join('\n');
  fs.writeFileSync(path.join(sandbox.pkg, 'SHA256SUMS'), sums);
  const result = runScript(sandbox, pkg.script);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /下载采集器产物或校验清单失败/);
  assert.deepEqual(fs.readdirSync(sandbox.tmp), []);
});

test('不支持架构在离线检测与下载前拒绝', (t) => {
  const sandbox = makeSandbox(t);
  prepareTools(sandbox, 'armv7l');
  const pkg = makePackage(sandbox);
  const result = runScript(sandbox, pkg.script);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /不支持的架构/);
});

test('缺少 SHA256SUMS 时回退在线模式并因无下载工具失败', (t) => {
  const sandbox = makeSandbox(t);
  prepareTools(sandbox);
  const pkg = makePackage(sandbox);
  fs.rmSync(path.join(sandbox.pkg, 'SHA256SUMS'));
  const result = runScript(sandbox, pkg.script);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /下载工具/);
  assert.deepEqual(fs.readdirSync(sandbox.tmp), []);
});

test('--uninstall 不需要 token 与网络（未安装时安全提示）', (t) => {
  if (INSTALL_PATHS.some((target) => fs.existsSync(target))) {
    t.skip('宿主已存在 subdeck-agent 安装，跳过卸载执行');
    return;
  }
  const sandbox = makeSandbox(t);
  prepareTools(sandbox);
  const pkg = makePackage(sandbox);
  shim(sandbox.bin, 'curl', 'exit 99');
  shim(sandbox.bin, 'wget', 'exit 99');
  const result = runScript(sandbox, pkg.script, { input: '', args: ['--uninstall'] });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /未安装|卸载完成/);
});

test('生成脚本头部包含 token/基地址/版本/探测目标且通过 sh -n', async () => {
  const { buildStandaloneAgentScript } =
    await import('../src/modules/monitor-hosts/install-script.js');
  const generated = buildStandaloneAgentScript({
    base: 'https://panel.example.com/deck',
    token,
    version,
    pingTarget: '223.5.5.5',
    installScript: fs.readFileSync(installScript, 'utf8'),
  });
  for (const expected of [
    token,
    'https://panel.example.com/deck',
    version,
    '223.5.5.5',
    'run_install',
  ]) {
    assert.ok(generated.includes(expected), `生成脚本缺少 ${expected}`);
  }
  assert.match(generated, /^#!\/bin\/sh\n/);
  const check = spawnSync('/bin/sh', ['-n'], { input: generated, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});
