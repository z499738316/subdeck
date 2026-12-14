/*
 * install.sh 试报错误分类（2.9.1）：
 * - 采集器 429 与其他退出码 2 的失败共用退出码，安装脚本必须按冻结的
 *   `HTTP 429` 行区分；429 输出「已跳过试报」提示且不再警告网络/服务不可用；
 * - 其他失败保持原警告，401 撤销安装、400 保留调度并提示 NTP；
 * - 文件/调度/退出码语义不变。
 * 在私有 mount namespace 内用 tmpfs 覆盖 /etc、/run、/usr/local/lib，
 * namespace 结束即消失，不触碰宿主安装。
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
  tmp: string;
  shim: string;
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const installScript = path.join(root, 'agent', 'install.sh');
import { AGENT_VERSION as version } from '../src/shared/agent-version.js';
const TOKEN = `hk_${'a'.repeat(32)}`;

const AGENT_BODY = `#!/bin/sh
case "$1" in
  --version) echo '${version}' ;;
  --once)
    case "\${FAKE_TRIAL_MODE:-ok}" in
      429)
        echo 'subdeck-agent: report failed: HTTP 429 上报过于频繁（约 60 秒周期，稍后重试）：上报过于频繁，请按 60 秒周期上报' >&2
        exit 2
        ;;
      500)
        echo 'subdeck-agent: report failed: HTTP 500 服务暂不可用' >&2
        exit 2
        ;;
      500-429-spoof)
        # 模拟恶意/异常服务端在 5xx 的 error.message 中内嵌完整 429 诊断前缀；
        # 采集器会把它拼在同一行末尾，安装脚本不得据此跳过警告。
        echo 'subdeck-agent: report failed: HTTP 500 服务暂不可用：subdeck-agent: report failed: HTTP 429 上报过于频繁（约 60 秒周期，稍后重试）' >&2
        exit 2
        ;;
      401)
        echo 'subdeck-agent: report failed: HTTP 401 token 无效或已轮换：主机凭据无效' >&2
        exit 3
        ;;
      400)
        echo 'subdeck-agent: report failed: HTTP 400 载荷无效或时钟偏差：采样时间戳超出允许窗口' >&2
        exit 4
        ;;
      *) exit 0 ;;
    esac
    ;;
  *) exit 0 ;;
esac
`;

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

function makeSandbox(t: TestContext): Sandbox {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-trial-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const sandbox = {
    base,
    downloads: path.join(base, 'downloads'),
    tmp: path.join(base, 'tmp'),
    shim: path.join(base, 'shim'),
  };
  for (const dir of [sandbox.downloads, sandbox.tmp, sandbox.shim]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.chmodSync(dir, 0o755);
  }
  const agent = path.join(sandbox.downloads, 'linux-amd64');
  fs.writeFileSync(agent, AGENT_BODY, { mode: 0o755 });
  fs.chmodSync(agent, 0o755);
  const sums = [`${sha256(installScript)}  install.sh`, `${sha256(agent)}  linux-amd64`].join('\n');
  fs.writeFileSync(path.join(sandbox.downloads, 'SHA256SUMS'), `${sums}\n`);
  fs.writeFileSync(path.join(sandbox.shim, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.chmodSync(path.join(sandbox.shim, 'systemctl'), 0o755);
  const curl = [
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
    `  */SHA256SUMS) cp '${sandbox.downloads}/SHA256SUMS' "$out" ;;`,
    `  *) cp '${sandbox.downloads}/linux-amd64' "$out" ;;`,
    'esac',
  ].join('\n');
  fs.writeFileSync(path.join(sandbox.shim, 'curl'), `${curl}\n`, { mode: 0o755 });
  fs.chmodSync(path.join(sandbox.shim, 'curl'), 0o755);
  return sandbox;
}

function namespaceScript(sandbox: Sandbox, mode: string) {
  return [
    'set -u',
    'mount --make-rprivate / || exit 90',
    'mount -t tmpfs tmpfs /etc || exit 91',
    "printf 'ID=debian\\n' > /etc/os-release",
    'mount -t tmpfs tmpfs /run || exit 92',
    'mkdir -p /run/systemd/system',
    'mount -t tmpfs tmpfs /usr/local/lib || exit 93',
    `cd '${sandbox.base}' || exit 97`,
    "export SUBDECK_AGENT_BASE_URL='https://subdeck.example.invalid'",
    `export SUBDECK_AGENT_VERSION='${version}'`,
    `export SUBDECK_AGENT_TOKEN='${TOKEN}'`,
    `export FAKE_TRIAL_MODE='${mode}'`,
    `export TMPDIR='${sandbox.tmp}'`,
    `export PATH='${sandbox.shim}:/usr/sbin:/usr/bin:/sbin:/bin'`,
    `sh '${installScript}'`,
    'rc=$?',
    'printf "INSTALL_RC=%s\\n" "$rc"',
    'printf "BIN_EXISTS=%s\\n" "$( [ -x /usr/local/lib/subdeck-agent/subdeck-agent ] && echo 1 || echo 0 )"',
    'printf "CONFIG_EXISTS=%s\\n" "$( [ -f /etc/subdeck-agent/config ] && echo 1 || echo 0 )"',
    'printf "TIMER_FILE=%s\\n" "$( [ -f /etc/systemd/system/subdeck-agent.timer ] && echo 1 || echo 0 )"',
    'printf "TMP_LEFT=%s\\n" "$(ls -A \'' + sandbox.tmp + '\' 2>/dev/null | wc -l)"',
    'exit 0',
  ].join('\n');
}

function runInstall(sandbox: Sandbox, mode: string): SpawnSyncReturns<string> {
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

test('试报 429：跳过试报提示、保留安装与调度、退出 2，不再警告网络/服务不可用', (t: TestContext) => {
  const blocked = namespaceBlocker();
  if (blocked) {
    t.skip(blocked);
    return;
  }
  const sandbox = makeSandbox(t);
  const result = runInstall(sandbox, '429');
  assertSetup(result);
  assert.equal(marker(result.stdout, 'INSTALL_RC'), '2', result.stderr);
  assert.equal(marker(result.stdout, 'BIN_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'CONFIG_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'TIMER_FILE'), '1');
  assert.equal(marker(result.stdout, 'TMP_LEFT'), '0');
  assert.match(result.stderr, /HTTP 429/);
  assert.match(result.stderr, /提示：试报被限流（429），已跳过试报；定时任务将在下一周期重试/);
  assert.doesNotMatch(result.stderr, /网络或服务暂不可用/);
  assert.doesNotMatch(result.stderr, /^警告/m);
});

test('试报 5xx：保留调度、原警告与退出 2，不误判为 429', (t: TestContext) => {
  const blocked = namespaceBlocker();
  if (blocked) {
    t.skip(blocked);
    return;
  }
  const sandbox = makeSandbox(t);
  const result = runInstall(sandbox, '500');
  assertSetup(result);
  assert.equal(marker(result.stdout, 'INSTALL_RC'), '2', result.stderr);
  assert.equal(marker(result.stdout, 'BIN_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'CONFIG_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'TIMER_FILE'), '1');
  assert.match(result.stderr, /HTTP 500/);
  assert.match(result.stderr, /警告：试报失败（网络或服务暂不可用），已保留调度，稍后将自动重试/);
  assert.doesNotMatch(result.stderr, /已跳过试报/);
});

test('试报 5xx 消息伪造 429 短语：仍按网络/服务警告，不跳过试报', (t: TestContext) => {
  const blocked = namespaceBlocker();
  if (blocked) {
    t.skip(blocked);
    return;
  }
  const sandbox = makeSandbox(t);
  const result = runInstall(sandbox, '500-429-spoof');
  assertSetup(result);
  assert.equal(marker(result.stdout, 'INSTALL_RC'), '2', result.stderr);
  assert.equal(marker(result.stdout, 'BIN_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'CONFIG_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'TIMER_FILE'), '1');
  assert.equal(marker(result.stdout, 'TMP_LEFT'), '0');
  assert.match(result.stderr, /HTTP 500/);
  assert.match(result.stderr, /警告：试报失败（网络或服务暂不可用），已保留调度，稍后将自动重试/);
  assert.doesNotMatch(result.stderr, /提示：试报被限流/);
  assert.doesNotMatch(result.stderr, /已跳过试报/);
});

test('试报 401：撤销安装并退出 3；400：保留调度、提示时钟并退出 4', (t: TestContext) => {
  const blocked = namespaceBlocker();
  if (blocked) {
    t.skip(blocked);
    return;
  }
  const unauthorized = runInstall(makeSandbox(t), '401');
  assertSetup(unauthorized);
  assert.equal(marker(unauthorized.stdout, 'INSTALL_RC'), '3', unauthorized.stderr);
  assert.equal(marker(unauthorized.stdout, 'BIN_EXISTS'), '0');
  assert.equal(marker(unauthorized.stdout, 'CONFIG_EXISTS'), '0');
  assert.match(unauthorized.stderr, /token 无效或已轮换，本次安装已撤销/);

  const badRequest = runInstall(makeSandbox(t), '400');
  assertSetup(badRequest);
  assert.equal(marker(badRequest.stdout, 'INSTALL_RC'), '4', badRequest.stderr);
  assert.equal(marker(badRequest.stdout, 'BIN_EXISTS'), '1');
  assert.equal(marker(badRequest.stdout, 'CONFIG_EXISTS'), '1');
  assert.equal(marker(badRequest.stdout, 'TIMER_FILE'), '1');
  assert.match(badRequest.stderr, /警告：试报被拒绝（可能时钟偏差）/);
  assert.match(badRequest.stderr, /NTP/);
});

test('试报成功：退出 0 且保留安装与调度', (t: TestContext) => {
  const blocked = namespaceBlocker();
  if (blocked) {
    t.skip(blocked);
    return;
  }
  const sandbox = makeSandbox(t);
  const result = runInstall(sandbox, 'ok');
  assertSetup(result);
  assert.equal(marker(result.stdout, 'INSTALL_RC'), '0', result.stderr);
  assert.equal(marker(result.stdout, 'BIN_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'CONFIG_EXISTS'), '1');
  assert.equal(marker(result.stdout, 'TIMER_FILE'), '1');
  assert.doesNotMatch(result.stderr, /HTTP 429|网络或服务暂不可用/);
});
