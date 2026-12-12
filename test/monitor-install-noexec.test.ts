/*
 * install.sh 临时目录 noexec 兼容（AC-12）：
 * - 在私有 mount namespace 中挂载 noexec tmpfs 模拟群晖 /tmp，离线包安装成功；
 * - 自动改用安装目录下的私有可执行目录，退出后不残留副本；
 * - 无任何可执行目录时输出 noexec + TMPDIR 重试指引并非零退出，无半安装；
 * - 正常可执行临时目录行为不变；篡改二进制仍在校验阶段拒绝。
 * 不触碰宿主 /etc、/run、/usr/local/lib：全部用 tmpfs 覆盖，namespace 结束即消失。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { SpawnSyncReturns } from 'node:child_process';
import { fileURLToPath } from 'node:url';

type Sandbox = {
  base: string;
  downloads: string;
  normal: string;
  noexec: string;
  shim: string;
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const installScript = path.join(root, 'agent', 'install.sh');
import { AGENT_VERSION as version } from '../src/shared/agent-version.js';
const TOKEN = `hk_${'a'.repeat(32)}`;

function namespaceBlocker() {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return '需要 root';
  const probe = spawnSync('unshare', ['-m', '/bin/sh', '-c', 'true'], { encoding: 'utf8' });
  if (probe.error) return `缺少 unshare：${probe.error.message}`;
  if (probe.status !== 0) return `unshare -m 不可用：${String(probe.stderr || '').trim()}`;
  return null;
}

function sha256(file: string) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** 模拟在线下载源：SHA256SUMS 覆盖 install.sh 与 linux-amd64。 */
function writeDownloads(dir: string) {
  fs.writeFileSync(
    path.join(dir, 'linux-amd64'),
    `#!/bin/sh\ncase "$1" in --version) echo ${version} ;; *) exit 0 ;; esac\n`,
    { mode: 0o755 },
  );
  fs.chmodSync(path.join(dir, 'linux-amd64'), 0o755);
  const sums = [
    `${sha256(installScript)}  install.sh`,
    `${sha256(path.join(dir, 'linux-amd64'))}  linux-amd64`,
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${sums}\n`);
}

function writeCurlShim(dir: string, srcDir: string) {
  const body = [
    '#!/bin/sh',
    'case " $* " in *" --version "*) echo "curl 8.0.0"; exit 0 ;; esac',
    'out=""; prev=""; url=""',
    'for a in "$@"; do',
    '  if [ "$prev" = "-o" ]; then out=$a; fi',
    '  case "$a" in https://*) url=$a ;; esac',
    '  prev=$a',
    'done',
    '[ -n "$out" ] || exit 2',
    'case "$url" in',
    `  */SHA256SUMS) cp '${srcDir}/SHA256SUMS' "$out" ;;`,
    `  *) cp '${srcDir}/linux-amd64' "$out" ;;`,
    'esac',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'curl'), `${body}\n`, { mode: 0o755 });
  fs.chmodSync(path.join(dir, 'curl'), 0o755);
}

function makeSandbox(t: TestContext): Sandbox {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-noexec-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const sandbox = {
    base,
    downloads: path.join(base, 'downloads'),
    normal: path.join(base, 'normal-tmp'),
    noexec: path.join(base, 'noexec'),
    shim: path.join(base, 'shim'),
  };
  for (const dir of [sandbox.downloads, sandbox.normal, sandbox.noexec, sandbox.shim]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.chmodSync(dir, 0o755);
  }
  fs.writeFileSync(path.join(sandbox.shim, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.chmodSync(path.join(sandbox.shim, 'systemctl'), 0o755);
  fs.writeFileSync(path.join(sandbox.shim, 'service'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.chmodSync(path.join(sandbox.shim, 'service'), 0o755);
  writeDownloads(sandbox.downloads);
  writeCurlShim(sandbox.shim, sandbox.downloads);
  return sandbox;
}

/** namespace 内固定步骤：隔离 /etc、/run、/usr/local/lib，按模式挂载临时目录。 */
function namespaceScript(sandbox: Sandbox, mode: string) {
  const mounts = [
    'mount -t tmpfs tmpfs /etc || exit 91',
    "printf 'ID=debian\\n' > /etc/os-release",
    'mount -t tmpfs tmpfs /run || exit 92',
    'mkdir -p /run/systemd/system',
  ];
  if (mode === 'dsm-noexec') {
    mounts.push(': > /etc/synoinfo.conf');
    mounts.push('mkdir -p /etc/cron.d');
  }
  if (mode === 'normal') {
    mounts.push('mount -t tmpfs tmpfs /usr/local/lib || exit 93');
  } else if (mode === 'noexec-auto' || mode === 'dsm-noexec') {
    mounts.push('mount -t tmpfs tmpfs /usr/local/lib || exit 93');
    mounts.push(`mount -t tmpfs -o noexec tmpfs '${sandbox.noexec}' || exit 94`);
  } else {
    mounts.push('mount -t tmpfs -o noexec tmpfs /usr/local/lib || exit 93');
    mounts.push(`mount -t tmpfs -o noexec tmpfs '${sandbox.noexec}' || exit 94`);
    mounts.push('mount -t tmpfs -o noexec tmpfs /var/tmp || exit 95');
    mounts.push('mount -t tmpfs -o noexec tmpfs /dev/shm || exit 96');
  }
  const tmpdir = mode === 'normal' ? sandbox.normal : sandbox.noexec;
  const env = [
    `SUBDECK_AGENT_BASE_URL='https://subdeck.example.invalid'`,
    `SUBDECK_AGENT_VERSION='${version}'`,
    `SUBDECK_AGENT_TOKEN='${TOKEN}'`,
    `TMPDIR='${tmpdir}'`,
    `PATH='${sandbox.shim}:/usr/sbin:/usr/bin:/sbin:/bin'`,
  ];
  return [
    'set -u',
    'mount --make-rprivate / || exit 90',
    ...mounts,
    `cd '${sandbox.base}' || exit 97`,
    ...env.map((line) => `export ${line}`),
    `sh '${installScript}'`,
    'rc=$?',
    'printf "INSTALL_RC=%s\\n" "$rc"',
    'printf "BIN_EXISTS=%s\\n" "$( [ -x /usr/local/lib/subdeck-agent/subdeck-agent ] && echo 1 || echo 0 )"',
    'printf "CONFIG_EXISTS=%s\\n" "$( [ -f /etc/subdeck-agent/config ] && echo 1 || echo 0 )"',
    'printf "CRON_FILE=%s\\n" "$( [ -f /etc/cron.d/subdeck-agent ] && echo 1 || echo 0 )"',
    'printf "BIN_DIR_LIST=%s\\n" "$(ls -A /usr/local/lib/subdeck-agent 2>/dev/null | tr \'\\n\' \',\')"',
    `printf "TMP_LEFT=%s\\n" "$(ls -A '${sandbox.noexec}' 2>/dev/null | wc -l)"`,
    'exit 0',
  ].join('\n');
}

function runNamespace(sandbox: Sandbox, mode: string): SpawnSyncReturns<string> {
  const scriptPath = path.join(sandbox.base, `run-${mode}.sh`);
  fs.writeFileSync(scriptPath, namespaceScript(sandbox, mode), { mode: 0o700 });
  return spawnSync('unshare', ['-m', '/bin/sh', scriptPath], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, PATH: process.env.PATH },
  });
}

function marker(stdout: string, name: string): string | null {
  const match = new RegExp(`^${name}=(.*)$`, 'm').exec(stdout);
  return match ? match[1] : null;
}

function assertSetup(result: SpawnSyncReturns<string>) {
  assert.equal(result.status, 0, `namespace 脚本失败：${result.stderr}`);
}

test('noexec 临时目录：自动切换私有可执行目录并安装成功，不残留副本', (t: TestContext) => {
  const blocked = namespaceBlocker();
  if (blocked) {
    t.skip(blocked);
    return;
  }
  const sandbox = makeSandbox(t);
  const result = runNamespace(sandbox, 'noexec-auto');
  assertSetup(result);
  assert.equal(marker(result.stdout, 'INSTALL_RC'), '0', `${result.stdout}\n${result.stderr}`);
  assert.equal(marker(result.stdout, 'BIN_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'CONFIG_EXISTS'), '1');
  assert.match(result.stderr, /临时目录不可执行（noexec）/);
  assert.match(result.stderr, /已改用私有可执行目录/);
  assert.equal(marker(result.stdout, 'TMP_LEFT'), '0', '临时目录清空');
  const leftovers = String(marker(result.stdout, 'BIN_DIR_LIST') || '')
    .split(',')
    .filter(Boolean);
  assert.deepEqual(leftovers.sort(), ['subdeck-agent'], '安装目录不残留可执行副本');
});

test('正常可执行临时目录：行为不变，不触发 noexec 切换', (t: TestContext) => {
  const blocked = namespaceBlocker();
  if (blocked) {
    t.skip(blocked);
    return;
  }
  const sandbox = makeSandbox(t);
  const result = runNamespace(sandbox, 'normal');
  assertSetup(result);
  assert.equal(marker(result.stdout, 'INSTALL_RC'), '0', result.stderr);
  assert.equal(marker(result.stdout, 'BIN_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'CONFIG_EXISTS'), '1');
  assert.doesNotMatch(result.stderr, /noexec/);
  assert.equal(marker(result.stdout, 'TMP_LEFT'), '0');
});

test('群晖 DSM（cron）noexec /tmp：自动切换后安装成功并写入调度', (t: TestContext) => {
  const blocked = namespaceBlocker();
  if (blocked) {
    t.skip(blocked);
    return;
  }
  const sandbox = makeSandbox(t);
  const result = runNamespace(sandbox, 'dsm-noexec');
  assertSetup(result);
  assert.equal(marker(result.stdout, 'INSTALL_RC'), '0', `${result.stdout}\n${result.stderr}`);
  assert.equal(marker(result.stdout, 'BIN_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'CONFIG_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'CRON_FILE'), '1', 'DSM cron 调度写入成功');
  assert.match(result.stderr, /临时目录不可执行（noexec）/);
  assert.match(result.stderr, /已改用私有可执行目录/);
  assert.equal(marker(result.stdout, 'TMP_LEFT'), '0');
});

test('所有目录均 noexec：输出 TMPDIR 指引并非零退出，无半安装', (t: TestContext) => {
  const blocked = namespaceBlocker();
  if (blocked) {
    t.skip(blocked);
    return;
  }
  const sandbox = makeSandbox(t);
  const result = runNamespace(sandbox, 'noexec-guidance');
  assertSetup(result);
  assert.notEqual(marker(result.stdout, 'INSTALL_RC'), '0');
  assert.equal(marker(result.stdout, 'BIN_EXISTS'), '0');
  assert.equal(marker(result.stdout, 'CONFIG_EXISTS'), '0');
  assert.equal(marker(result.stdout, 'TMP_LEFT'), '0');
  assert.match(result.stderr, /临时目录不可执行（noexec）/);
  assert.match(result.stderr, /TMPDIR=\/var\/tmp sh <安装脚本或安装命令>/);
  assert.match(result.stderr, /sudo env TMPDIR=\/var\/tmp/);
  assert.match(result.stderr, /未写入采集器二进制、配置或调度/);
});

test('篡改二进制：SHA-256 校验阶段拒绝，不执行也不写文件', (t: TestContext) => {
  const blocked = namespaceBlocker();
  if (blocked) {
    t.skip(blocked);
    return;
  }
  const sandbox = makeSandbox(t);
  fs.appendFileSync(path.join(sandbox.downloads, 'linux-amd64'), '\n#tampered\n');
  const result = runNamespace(sandbox, 'normal');
  assertSetup(result);
  assert.notEqual(marker(result.stdout, 'INSTALL_RC'), '0');
  assert.equal(marker(result.stdout, 'BIN_EXISTS'), '0');
  assert.equal(marker(result.stdout, 'CONFIG_EXISTS'), '0');
  assert.match(result.stderr, /二进制校验失败|校验失败/);
  assert.equal(marker(result.stdout, 'TMP_LEFT'), '0');
});
