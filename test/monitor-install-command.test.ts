/*
 * 安装/卸载命令生成（纯函数）：
 * - 一条可粘贴 POSIX sh 片段，mktemp -d + umask 077 + trap 清理；
 * - 下载 install.sh 与 SHA256SUMS 到临时文件，sha256sum（无则 openssl）校验后才执行；
 * - 只接受 HTTPS URL；curl 固定 --proto '=https' --proto-redir '=https' --max-redirs 0，
 *   wget 必须支持 --https-only/--max-redirect=0；能力不足拒绝，不使用 -k；
 * - 空文件/清单缺条目立即非零退出；
 * - token 只经 stdin 传递（命令文本里只出现一次），sudo 形态用 sudo env；
 * - 卸载命令不含 token；base 非法一律 400；所有片段通过 sh -n。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { HttpError } from '../src/infra/errors.js';
import { AGENT_VERSION, isAgentVersion } from '../src/shared/agent-version.js';
import {
  buildInstallCommands,
  buildShortInstallCommands,
  normalizeInstallBase,
  SHORT_COMPAT_JUDGE,
} from '../src/modules/monitor-hosts/install-command.js';
import { normalizeAccessBase } from '../src/modules/monitor-hosts/install-script.js';

const TOKEN = `hk_${'a'.repeat(32)}`;

function assertBadBase(raw: string | number | null) {
  assert.throws(
    () => normalizeInstallBase(raw),
    (error) => error instanceof HttpError && error.status === 400,
    `应拒绝：${String(raw)}`,
  );
}

test('HTTPS 安装命令：先下载校验后执行、token 只经 stdin、无 curl|sh', () => {
  const base = 'https://panel.example.com';
  const commands = buildInstallCommands({ base, token: TOKEN, version: '9.9.9' });
  assert.equal(commands.version, '9.9.9');
  for (const key of ['root', 'sudo', 'uninstall'] as const) {
    assert.equal(typeof commands[key], 'string');
    assert.ok(commands[key].startsWith('( '));
    assert.ok(commands[key].endsWith(')'));
    assert.match(commands[key], /mktemp -d/);
    assert.match(commands[key], /umask 077/);
    assert.match(commands[key], /trap 'rm -rf "\$d"'/);
    assert.match(commands[key], /dl\(\)\{/);
    assert.match(
      commands[key],
      /curl -fsSL --proto '=https' --proto-redir '=https' --max-redirs 0/,
    );
    assert.match(commands[key], /wget --https-only --max-redirect=0/);
    assert.match(commands[key], /wget --help 2>&1 \| grep -q -- --https-only/);
    assert.doesNotMatch(commands[key], /uclient-fetch/);
    assert.match(commands[key], /\[ -s install\.sh \]/);
    assert.match(commands[key], /\[ -s SHA256SUMS \]/);
    assert.match(commands[key], /grep -q ' install\.sh\$' SHA256SUMS/);
    assert.match(commands[key], /grep ' install\.sh\$' SHA256SUMS \| sha256sum -c -/);
    assert.match(commands[key], /openssl dgst -sha256 -r install\.sh/);
    assert.doesNotMatch(commands[key], /\bcurl\b[^;|]*\|\s*sh/);
    assert.doesNotMatch(commands[key], /(^|\s)-k(\s|$)|--insecure|no-check-certificate/);
    assert.ok(
      commands[key].includes(`${base}/api/v1/host/agent/9.9.9/install.sh`),
      '版本化安装脚本地址',
    );
    assert.ok(commands[key].includes(`${base}/api/v1/host/agent/9.9.9/SHA256SUMS`));
  }
  assert.equal(commands.root.split(TOKEN).length - 1, 1);
  assert.match(commands.root, /printf '%s' 'hk_[A-Za-z0-9]+' \| SUBDECK_AGENT_BASE_URL=/);
  assert.match(commands.root, /SUBDECK_AGENT_VERSION='9\.9\.9' sh "\$d\/install\.sh"/);
  assert.doesNotMatch(commands.root, /sudo/);
  assert.equal(commands.sudo.split(TOKEN).length - 1, 1);
  assert.match(commands.sudo, /printf '%s' 'hk_[A-Za-z0-9]+' \| sudo env SUBDECK_AGENT_BASE_URL=/);
  assert.match(commands.sudo, /sudo env .* sh -c /);
  assert.equal(commands.uninstall.includes(TOKEN), false);
  assert.match(commands.uninstall, /sh "\$d\/install\.sh" --uninstall/);
});

test('HTTP base 仍拒绝非 HTTPS 下载；片段通过 sh -n 且执行前失败', () => {
  const commands = buildInstallCommands({
    base: 'http://192.0.2.1:8080',
    token: TOKEN,
    version: '9.9.9',
  });
  assert.match(commands.root, /拒绝非 HTTPS 下载/);
  assert.doesNotMatch(commands.root, /--proto '=http,https'/);
  assert.doesNotMatch(commands.root, /uclient-fetch/);
  assert.doesNotMatch(commands.root, /-k\b/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-sh-'));
  try {
    const file = path.join(dir, 'commands.sh');
    fs.writeFileSync(file, `${commands.root}\n${commands.sudo}\n${commands.uninstall}\n`);
    const syntax = spawnSync('sh', ['-n', file], { encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
    // 非 HTTPS 命令在下载阶段直接失败，不执行安装脚本。
    const run = spawnSync('sh', ['-c', commands.root], { encoding: 'utf8', timeout: 15_000 });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /拒绝非 HTTPS 下载/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTPS 命令：下载工具无法证明强制 HTTPS 能力时拒绝，不降级', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-dl-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  try {
    for (const name of ['mktemp', 'rm']) {
      const source = spawnSync('sh', ['-c', `command -v ${name}`], {
        encoding: 'utf8',
      }).stdout?.trim();
      assert.ok(source, `宿主缺少 ${name}`);
      fs.symlinkSync(source, path.join(bin, name));
    }
    for (const name of ['curl', 'wget']) {
      const file = path.join(bin, name);
      fs.writeFileSync(file, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      fs.chmodSync(file, 0o755);
    }
    const commands = buildInstallCommands({
      base: 'https://panel.example.com',
      token: TOKEN,
      version: '9.9.9',
    });
    const result = spawnSync('/bin/sh', ['-c', commands.root], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, PATH: bin },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /curl 或 GNU wget|未找到支持强制 HTTPS/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('默认版本取 AGENT_VERSION；非法 token/version 拒绝', () => {
  const commands = buildInstallCommands({ base: 'https://panel.example.com', token: TOKEN });
  assert.equal(commands.version, AGENT_VERSION);
  assert.throws(() => buildInstallCommands({ base: 'https://a.example', token: 'hk_short' }));
  assert.throws(() => buildInstallCommands({ base: 'https://a.example', token: `${TOKEN}' ; id` }));
  assert.throws(() =>
    buildInstallCommands({ base: 'https://a.example', token: TOKEN, version: '1.2.3;rm' }),
  );
  // C-10：构建/路由/安装命令统一为严格 x.y.z，预发布与构建元数据不生成命令。
  for (const version of ['1.2', '1.2.3-rc1', '1.2.3+build.4', 'v1.2.3']) {
    assert.throws(
      () => buildInstallCommands({ base: 'https://a.example', token: TOKEN, version }),
      `应拒绝版本 ${version}`,
    );
  }
});

test('采集器版本格式统一为严格 x.y.z（构建/路由/安装命令同口径）', () => {
  for (const value of ['0.0.0', '2.7.4', '10.20.30']) assert.equal(isAgentVersion(value), true);
  for (const value of ['2.7', '2.7.4-rc1', '2.7.4+build', 'v2.7.4', '', 2.7, null]) {
    assert.equal(isAgentVersion(value), false, `应拒绝 ${String(value)}`);
  }
  assert.equal(isAgentVersion(AGENT_VERSION), true, 'AGENT_VERSION 必须可用于采集器产物路径');
});

test('normalizeInstallBase 白名单与规范化', () => {
  assert.equal(normalizeInstallBase('https://example.com'), 'https://example.com');
  assert.equal(normalizeInstallBase('https://example.com/'), 'https://example.com');
  assert.equal(normalizeInstallBase('http://192.0.2.1:8080'), 'http://192.0.2.1:8080');
  assert.equal(normalizeInstallBase('https://[2001:db8::1]'), 'https://[2001:db8::1]');

  const invalid = [
    '',
    '   ',
    'example.com',
    'ftp://example.com',
    'https://user:pass@example.com',
    'https://example.com/?a=1',
    'https://example.com/#x',
    'https://example.com/deck/../evil',
    'https://example.com/%2e%2e/evil',
    "https://example.com'/deck",
    'https://example.com/a b',
    'https://example.com/a;b',
    'https://example.com/`id`',
    'https://example.com/<x>',
    'https://example.com\\deck',
  ];
  for (const raw of invalid) assertBadBase(raw);
  assertBadBase(42);
  assertBadBase(null);
});

test('normalizeAccessBase 只接受站点根：/deck 等路径前缀一律 400', () => {
  assert.equal(normalizeAccessBase('https://example.com'), 'https://example.com');
  assert.equal(normalizeAccessBase('https://example.com/'), 'https://example.com');
  assert.equal(normalizeAccessBase('https://example.com:8443'), 'https://example.com:8443');
  for (const raw of [
    'https://example.com/deck',
    'https://example.com/deck/',
    'https://example.com/deck/install',
    'https://example.com/subpath',
  ]) {
    assert.throws(
      () => normalizeAccessBase(raw),
      (error) =>
        error instanceof HttpError && error.status === 400 && error.message.includes('站点根'),
      `应拒绝部署前缀：${raw}`,
    );
  }
  // 非 HTTPS 仍先被统一拒绝。
  assert.throws(
    () => normalizeAccessBase('http://example.com'),
    (error) => error instanceof HttpError && error.status === 400,
  );
});

/* ---------- 一次性短命令：三种 POSIX sh 形态与 root/sudo 语义 ---------- */

const SHORT_URL_SAMPLE = `https://panel.example.com/install/${'a'.repeat(32)}`;

function shortBin(dir: string, { sudo }: { sudo: boolean }) {
  fs.mkdirSync(dir, { mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  for (const name of ['sh', 'id']) {
    const target = spawnSync('sh', ['-c', `command -v ${name}`], {
      encoding: 'utf8',
    }).stdout?.trim();
    fs.symlinkSync(target, path.join(dir, name));
  }
  const curlBody = [
    '#!/bin/sh',
    'while IFS= read -r line || [ -n "$line" ]; do printf \'%s\\n\' "$line"; done < "$FAKE_SCRIPT"',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'curl'), `${curlBody}\n`, { mode: 0o755 });
  if (sudo) {
    fs.writeFileSync(
      path.join(dir, 'sudo'),
      '#!/bin/sh\nprintf \'%s\\n\' used > "$SUDO_MARKER"\nexec "$@"\n',
      { mode: 0o755 },
    );
  }
  return dir;
}

function runShort(command: string, bin: string, env: Record<string, string>) {
  return spawnSync('/bin/sh', ['-c', command], {
    encoding: 'utf8',
    timeout: 15_000,
    env: { PATH: bin, ...env },
  });
}

function markerLines(file: string) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
}

test('短命令三形态：POSIX sh 语法、root/sudo 语义与无 sudo 明确失败', (t: TestContext) => {
  const commands = buildShortInstallCommands(SHORT_URL_SAMPLE);
  assert.equal(commands.root, `curl -fsSL '${SHORT_URL_SAMPLE}' | sh`);
  assert.equal(commands.sudo, `curl -fsSL '${SHORT_URL_SAMPLE}' | sudo sh`);
  assert.equal(commands.compat, `curl -fsSL '${SHORT_URL_SAMPLE}' | sh -c '${SHORT_COMPAT_JUDGE}'`);
  for (const text of Object.values(commands)) {
    const syntax = spawnSync('sh', ['-n', '-c', text], { encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
    assert.equal(text.includes('bash'), false);
    assert.equal(text.includes('hk_'), false);
  }
  assert.throws(() => buildShortInstallCommands('http://panel.example.com/install/x'));
  assert.throws(() => buildShortInstallCommands("https://a.example/' ; id"));

  if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
    t.skip('需要 root 运行 root/无 sudo 的短命令语义用例');
    return;
  }
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-short-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  fs.chmodSync(sandbox, 0o755);
  const bin = shortBin(path.join(sandbox, 'bin'), { sudo: false });
  const script = path.join(sandbox, 'bootstrap.sh');
  fs.writeFileSync(script, '#!/bin/sh\nprintf \'%s\\n\' run >> "$MARKER_FILE"\n');
  const marker = path.join(sandbox, 'marker');
  const env = { FAKE_SCRIPT: script, MARKER_FILE: marker, SUDO_MARKER: path.join(sandbox, 'sudo') };

  const rootRun = runShort(commands.root, bin, env);
  assert.equal(rootRun.status, 0, rootRun.stderr);
  assert.deepEqual(markerLines(marker), ['run']);
  fs.rmSync(marker, { force: true });

  const compatRun = runShort(commands.compat, bin, env);
  assert.equal(compatRun.status, 0, compatRun.stderr);
  assert.deepEqual(markerLines(marker), ['run'], 'root 分支直接执行一次，不依赖 sudo');
  fs.rmSync(marker, { force: true });

  const setprivPath = spawnSync('sh', ['-c', 'command -v setpriv'], {
    encoding: 'utf8',
  }).stdout?.trim();
  if (!setprivPath) {
    t.skip('缺少 setpriv，跳过非 root 无 sudo 用例');
    return;
  }
  const noSudo = spawnSync(
    setprivPath,
    ['--reuid=65534', '--regid=65534', '--clear-groups', '/bin/sh', '-c', commands.compat],
    { encoding: 'utf8', timeout: 15_000, env: { PATH: bin, ...env } },
  );
  assert.notEqual(noSudo.status, 0);
  assert.match(noSudo.stderr, /需要 root 或 sudo 权限/);
  assert.deepEqual(markerLines(marker), [], '非 root 无 sudo 不得执行安装脚本');
});

test('兼容/ sudo 短命令：sudo 存在时经 sudo 执行且只执行一次', (t: TestContext) => {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
    t.skip('需要 root 以便降权到 nobody 模拟非 root');
    return;
  }
  const setpriv = spawnSync('sh', ['-c', 'command -v setpriv'], {
    encoding: 'utf8',
  }).stdout?.trim();
  if (!setpriv) {
    t.skip('缺少 setpriv');
    return;
  }
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-short-sudo-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  fs.chmodSync(sandbox, 0o755);
  const work = path.join(sandbox, 'work');
  fs.mkdirSync(work, { mode: 0o777 });
  fs.chmodSync(work, 0o777);
  const bin = shortBin(path.join(sandbox, 'bin'), { sudo: true });
  const script = path.join(sandbox, 'bootstrap.sh');
  fs.writeFileSync(script, '#!/bin/sh\nprintf \'%s\\n\' run >> "$MARKER_FILE"\n');
  const marker = path.join(work, 'marker');
  const sudoMarker = path.join(work, 'sudo-marker');
  const env = {
    PATH: bin,
    FAKE_SCRIPT: script,
    MARKER_FILE: marker,
    SUDO_MARKER: sudoMarker,
  };
  for (const command of [
    buildShortInstallCommands(SHORT_URL_SAMPLE).compat,
    buildShortInstallCommands(SHORT_URL_SAMPLE).sudo,
  ]) {
    fs.rmSync(marker, { force: true });
    fs.rmSync(sudoMarker, { force: true });
    const result = spawnSync(
      setpriv,
      ['--reuid=65534', '--regid=65534', '--clear-groups', '/bin/sh', '-c', command],
      { encoding: 'utf8', timeout: 15_000, env },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(markerLines(marker), ['run'], '只执行一次安装脚本');
    assert.deepEqual(markerLines(sudoMarker), ['used'], '经 sudo 分支执行');
  }
});
