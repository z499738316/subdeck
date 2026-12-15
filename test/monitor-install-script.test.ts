import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { SpawnSyncReturns } from 'node:child_process';
import { fileURLToPath } from 'node:url';

type Sandbox = { dir: string; shimDir: string; tmpDir: string };
type RunInstallOptions = {
  input?: string;
  env?: Record<string, string>;
  args?: string[];
  scriptPath?: string;
};

/*
 * 主机采集器安装脚本的静态安全断言 + 沙箱可执行失败路径。
 * 不触碰系统 /usr/local、/etc：所有用例都在下载/写入前拒绝。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'agent', 'install.sh');
const validToken = `hk_${'a'.repeat(32)}`;

function makeSandbox(t: TestContext): Sandbox {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-install-test-'));
  const shimDir = path.join(dir, 'shim');
  const tmpDir = path.join(dir, 'tmp');
  fs.mkdirSync(shimDir);
  fs.mkdirSync(tmpDir);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, shimDir, tmpDir };
}

function commandPath(name: string) {
  return spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout?.trim() || '';
}

function writeShim(shimDir: string, name: string, body: string) {
  const file = path.join(shimDir, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

function runInstall(
  sandbox: Sandbox,
  { input, env = {}, args = [], scriptPath = script }: RunInstallOptions,
): SpawnSyncReturns<string> {
  return spawnSync('/bin/sh', [scriptPath, ...args], {
    input,
    encoding: 'utf8',
    timeout: 30000,
    env: {
      ...process.env,
      PATH: `${sandbox.shimDir}:${process.env.PATH}`,
      TMPDIR: sandbox.tmpDir,
      SUBDECK_AGENT_BASE_URL: 'https://subdeck.example.invalid',
      SUBDECK_AGENT_VERSION: '2.7.4',
      ...env,
    },
  });
}

function assertRejectedWithoutWrites(
  sandbox: Sandbox,
  result: SpawnSyncReturns<string>,
  pattern: RegExp,
) {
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
  const forbidden: Array<[RegExp, string]> = [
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

test('install.sh 卸载/清理路径覆盖 .prev 与临时 .prev-*，不使用宽泛删除', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.ok(source.includes('"$BIN_PATH.prev"'), '卸载/清理必须包含固定 .prev 名称');
  assert.match(
    source,
    /for prev_tmp in "\$BIN_DIR"\/\.prev-\*;\s*do/,
    '必须按固定前缀清理临时 .prev-*',
  );
  assert.doesNotMatch(source, /rm\s+-rf\s+"?\$BIN_DIR/);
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
    "--proto '=https' --proto-redir '=https' --max-redirs 0",
    '--https-only --max-redirect=0',
    '拒绝非 HTTPS 下载',
    '临时目录不可执行（noexec）',
    'TMPDIR=/var/tmp',
    '.subdeck-agent-exec.',
    'dir_is_executable',
    'try_exec_copy',
  ]) {
    assert.ok(source.includes(expected), `缺少：${expected}`);
  }
  assert.match(source, /hk_\*\)/, 'token 只按前缀与字符集校验');
});

test('不支持的架构在下载/写入前拒绝', (t: TestContext) => {
  const sandbox = makeSandbox(t);
  writeShim(
    sandbox.shimDir,
    'uname',
    'case "$1" in -s) echo Linux ;; -m) echo armv7l ;; *) echo Linux ;; esac',
  );
  const result = runInstall(sandbox, { input: validToken });
  assertRejectedWithoutWrites(sandbox, result, /架构/);
});

test('非 Linux 系统在下载/写入前拒绝', (t: TestContext) => {
  const sandbox = makeSandbox(t);
  writeShim(
    sandbox.shimDir,
    'uname',
    'case "$1" in -s) echo Darwin ;; -m) echo x86_64 ;; *) echo Darwin ;; esac',
  );
  const result = runInstall(sandbox, { input: validToken });
  assertRejectedWithoutWrites(sandbox, result, /Linux/);
});

test('非法 token 按字面拒绝，不执行且不留文件', (t: TestContext) => {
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

test('非法基地址/版本/探测目标在下载/写入前拒绝', (t: TestContext) => {
  const sandbox = makeSandbox(t);
  const cases: Array<{ env: Record<string, string>; pattern: RegExp; detail?: string }> = [
    { env: { SUBDECK_AGENT_BASE_URL: 'ftp://example.com' }, pattern: /https/ },
    {
      env: { SUBDECK_AGENT_BASE_URL: 'http://example.com' },
      pattern: /HTTPS/,
      detail: '非 HTTPS 基地址必须拒绝，不降级',
    },
    { env: { SUBDECK_AGENT_BASE_URL: 'https://example.com;id' }, pattern: /非法字符/ },
    { env: { SUBDECK_AGENT_BASE_URL: 'https://user@example.com' }, pattern: /用户信息/ },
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

test('缺少下载工具/校验工具在写入前拒绝', (t: TestContext) => {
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

/** 仅当宿主能走完 Debian/Ubuntu/CentOS systemd 分支时才运行下载阶段用例。 */
function systemdHostReady(t: TestContext) {
  const osRelease = fs.existsSync('/etc/os-release')
    ? fs.readFileSync('/etc/os-release', 'utf8')
    : '';
  const hostId = /^ID="?(?:debian|ubuntu|centos)"?$/m.test(osRelease);
  if (!hostId || !fs.existsSync('/run/systemd/system')) {
    t.skip('需要 Debian/Ubuntu/CentOS systemd 宿主以走完系统识别');
    return false;
  }
  return true;
}

function linkTools(dir: string, names: string[]) {
  for (const name of names) {
    const source = commandPath(name);
    if (!source) return false;
    fs.symlinkSync(source, path.join(dir, name));
  }
  return true;
}

test('下载证书/重定向失败在写入前非零退出且不留临时文件', (t: TestContext) => {
  if (!systemdHostReady(t)) return;
  const sandbox = makeSandbox(t);
  if (!linkTools(sandbox.shimDir, ['id', 'tr', 'sha256sum'])) {
    t.skip('宿主缺少 id/tr/sha256sum');
    return;
  }
  writeShim(
    sandbox.shimDir,
    'uname',
    'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac',
  );
  writeShim(sandbox.shimDir, 'systemctl', 'exit 0');
  // 能力探测通过，实际下载模拟 curl 47/60（重定向超限/TLS 证书失败）。
  writeShim(
    sandbox.shimDir,
    'curl',
    'case " $* " in *" --version "*) echo "curl 8.0.0"; exit 0 ;; esac; ' +
      'echo "curl: (60) SSL certificate problem" >&2; exit 60',
  );
  const result = runInstall(sandbox, { input: validToken });
  assertRejectedWithoutWrites(sandbox, result, /下载采集器产物|CA 证书/);
});

test('下载工具无法证明强制 HTTPS 能力时拒绝安装', (t: TestContext) => {
  if (!systemdHostReady(t)) return;
  const sandbox = makeSandbox(t);
  const bin = path.join(sandbox.dir, 'bin');
  fs.mkdirSync(bin);
  if (!linkTools(bin, ['id', 'tr'])) {
    t.skip('宿主缺少 id/tr');
    return;
  }
  writeShim(
    bin,
    'uname',
    'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac',
  );
  writeShim(bin, 'systemctl', 'exit 0');
  writeShim(bin, 'curl', 'exit 1');
  writeShim(bin, 'wget', 'exit 1');
  writeShim(bin, 'uclient-fetch', 'exit 0');
  const result = runInstall(sandbox, { input: validToken, env: { PATH: bin } });
  assertRejectedWithoutWrites(sandbox, result, /uclient-fetch.*curl 或 GNU wget|GNU wget/);
});

test('下载文件为空时拒绝安装（防空文件假成功）', (t: TestContext) => {
  if (!systemdHostReady(t)) return;
  const sandbox = makeSandbox(t);
  if (!linkTools(sandbox.shimDir, ['id', 'tr', 'sha256sum'])) {
    t.skip('宿主缺少 id/tr/sha256sum');
    return;
  }
  writeShim(
    sandbox.shimDir,
    'uname',
    'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac',
  );
  writeShim(sandbox.shimDir, 'systemctl', 'exit 0');
  writeShim(
    sandbox.shimDir,
    'curl',
    'case " $* " in *" --version "*) echo "curl 8.0.0"; exit 0 ;; esac; ' +
      'out=""; prev=""; for a in "$@"; do if [ "$prev" = "-o" ]; then out=$a; fi; prev=$a; done; ' +
      '[ -n "$out" ] && : > "$out"; exit 0',
  );
  const result = runInstall(sandbox, { input: validToken });
  assertRejectedWithoutWrites(sandbox, result, /下载采集器产物/);
});

test('非 root 且无 sudo 在写入前拒绝', (t: TestContext) => {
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
        SUBDECK_AGENT_BASE_URL: 'https://subdeck.example.invalid',
        SUBDECK_AGENT_VERSION: '2.7.4',
      },
    },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /root|sudo/);
  assert.deepEqual(fs.readdirSync(sandbox.tmpDir), []);
});

test('下载基址只使用 /api/v1/host/agent，不含旧 /api/host/agent', () => {
  const text = fs.readFileSync(script, 'utf8');
  assert.match(text, /\$\{BASE\}\/api\/v1\/host\/agent\/\$\{VERSION\}/);
  assert.equal(text.includes('/api/host/agent'), false, '旧下载基址不得回流');
});
